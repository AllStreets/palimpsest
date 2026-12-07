"""The school's trainer (Phase 4): one warm process the engine talks to in JSON lines.

Each request on stdin is one line, {"id": ..., "cmd": ..., ...}; each answer on stdout is one
line with the same id and "ok". train_net and predict_net run the small nets (nets.py);
lora_train fine-tunes the base model with mlx-lm (ruling 24); download_base fetches the base
model on his click. `school.py ping` answers once and exits, for the engine's setup check.

It runs under the trainer's sandbox profile with HF_HUB_OFFLINE=1; nothing here reaches the
network, and versions are read from package metadata, so a ping never starts the GPU. The one
exception is download_base, which the engine starts alone under a profile whose only network
allow is its egress proxy's loopback port, with HF_HUB_OFFLINE unset and HTTPS_PROXY set to it.

When the engine's gate closes (battery, warm, he is back) the engine sends SIGTERM and, ten
seconds later, SIGKILL. SIGTERM sets `STOPPING`; a long command checks `stopping()` between
steps, writes what it has, answers with "stopped": true, and the process exits 0 without
reading another request. Progress goes to stdout as {"id", "step", "of"} lines and each save as
{"id", "saved": step}, which is how the engine counts the steps a pause lost.
"""
import contextlib
import importlib.metadata
import json
import math
import os
import platform
import re
import shutil
import signal
import sys
import time
import types

STOPPING = False


def stopping():
    return STOPPING


def on_sigterm(_signum, _frame):
    global STOPPING
    STOPPING = True


def progress(rid, step, of):
    print(json.dumps({"id": rid, "step": step, "of": of}), flush=True)


def saved(rid, step):
    print(json.dumps({"id": rid, "saved": step}), flush=True)


def version(dist):
    try:
        return importlib.metadata.version(dist)
    except importlib.metadata.PackageNotFoundError:
        return None


def ping(_request):
    return {"pong": True, "python": platform.python_version(), "arch": platform.machine(), "mlx": version("mlx"), "mlx_lm": version("mlx-lm")}


def sleep(request):
    """A test command: `steps` steps over `seconds`, a progress line each, the last step written to
    `out` (a JSON file in the school) at the end or on SIGTERM, which stops it between steps."""
    seconds = float(request.get("seconds", 1))
    steps = max(1, int(request.get("steps", 1)))
    out = request.get("out")
    step = 0
    while step < steps and not stopping():
        time.sleep(seconds / steps)
        step += 1
        progress(request.get("id"), step, steps)
    if isinstance(out, str) and out:
        tmp = out + ".part"
        with open(tmp, "w") as f:
            json.dump({"step": step, "of": steps}, f)
        os.replace(tmp, out)
        saved(request.get("id"), step)
    return {"step": step, "of": steps, "stopped": stopping()}


def train_net(request):
    """Train one small net (trainer/nets.py, ruling 8); a {"saved": epoch} line at each checkpoint."""
    import nets  # MLX loads only when a net is trained or run, never for a ping

    rid = request.get("id")
    return nets.train_net(request, stopping=stopping, progress=lambda step, of: progress(rid, step, of), saved=lambda step: saved(rid, step))


def predict_net(request):
    """A trained net's outputs on raw feature rows: the trainer's half of the parity check."""
    import nets

    return nets.predict_net(request)


# The flags the engine sends lora_train (ruling 24), and the ones a test may add; nothing else, so no
# request can turn on a report to a remote service or read a config file of its own.
LORA_FLAGS = {
    "--model": True, "--train": False, "--data": True, "--fine-tune-type": True, "--num-layers": True,
    "--batch-size": True, "--iters": True, "--learning-rate": True, "--max-seq-length": True,
    "--mask-prompt": False, "--grad-checkpoint": False, "--save-every": True, "--adapter-path": True,
    "--resume-adapter-file": True, "--seed": True, "--steps-per-eval": True, "--val-batches": True,
    "--steps-per-report": True,
}


def lora_args(argv):
    if not isinstance(argv, list) or not all(isinstance(a, str) for a in argv):
        raise ValueError("args is a list of strings")
    i = 0
    while i < len(argv):
        name = argv[i]
        if name not in LORA_FLAGS:
            raise ValueError(f"flag not allowed: {name}")
        i += 2 if LORA_FLAGS[name] else 1
    if i != len(argv):
        raise ValueError(f"flag without a value: {argv[-1]}")
    for needed in ("--model", "--data", "--adapter-path", "--iters", "--train"):
        if needed not in argv:
            raise ValueError(f"lora_train needs {needed}")


def lora_parameters(p):
    """A bred child's LoRA rank, scale and dropout (Stage 5), checked; None keeps mlx-lm's defaults (rank 8, scale 20)."""
    if p is None:
        return None
    if not isinstance(p, dict) or set(p) - {"rank", "scale", "dropout"}:
        raise ValueError("lora_parameters holds rank, scale and dropout only")
    rank = p.get("rank", 8)
    scale = p.get("scale", 20.0)
    dropout = p.get("dropout", 0.0)
    if not isinstance(rank, int) or isinstance(rank, bool) or not 1 <= rank <= 256:
        raise ValueError("rank is a whole number from 1 to 256")
    if not isinstance(scale, (int, float)) or isinstance(scale, bool) or not 0 < scale <= 100:
        raise ValueError("scale is a number in (0, 100]")
    if not isinstance(dropout, (int, float)) or isinstance(dropout, bool) or not 0 <= dropout <= 0.5:
        raise ValueError("dropout is a number from 0 to 0.5")
    return {"rank": rank, "scale": float(scale), "dropout": float(dropout)}


def train_dtype(model):
    """Casts every float16 weight of `model` to bfloat16 and answers "float16", or None when it held none.

    mlx-community's Qwen2.5-Coder-7B-Instruct-4bit keeps its quantization scales and biases, its norms
    and its attention biases in float16, so mlx-lm trains it in float16. Qwen2.5's activations outgrow
    float16's range (65504) on long sequences; one step that overflows gives Adam an inf gradient and
    every LoRA weight is NaN after it (lora-66f6304a, Dec 3: finite at step 50, NaN by step 100).
    bfloat16 has float32's range. The 4-bit weights themselves (uint32) are left as they are.
    """
    import mlx.core as mx
    from mlx.utils import tree_flatten

    if not any(v.dtype == mx.float16 for _, v in tree_flatten(model.parameters())):
        return None
    model.set_dtype(mx.bfloat16, predicate=lambda d: d == mx.float16)
    return "float16"


def serve(argv, server=None, cast=train_dtype):
    """mlx_lm.server, the model it loads (the base and its adapter) cast as `train_dtype` casts a train's.

    A graduate's adapter is trained on the base in bfloat16 (Dec 3); served over the float16 base,
    its activations could overflow as the train's did. mlx_lm 0.32.2's server has no dtype flag, so
    its `load` is wrapped. `argv` is mlx_lm.server's own command line, from "mlx_lm.server" on.
    The engine runs this as `python -I -B -c <import school; school.serve(sys.argv[1:])> mlx_lm.server ...`.
    """
    if server is None:
        import mlx_lm.server as server
    real_load = server.load

    def load(*a, **kw):
        loaded = real_load(*a, **kw)
        cast(loaded[0])
        return loaded

    server.load = load
    sys.argv = list(argv)
    return server.main()


def loss_value(x):
    """A loss as a JSON value: the float, or "nan", "inf" or "-inf" (JSON has no NaN; the engine reads these)."""
    v = float(x)
    return v if math.isfinite(v) else str(v)


def lora_train(request):
    """Fine-tune with mlx-lm's own trainer, in this process (ruling 24).

    `args` is mlx_lm.lora's argv; `start` is the step the run resumes from (its adapter is
    `--resume-adapter-file`) and `of` the steps of the whole LoRA. Progress and saves are counted
    from `start`, so a resumed run reports the LoRA's own steps. A {"saved": step} line follows each
    checkpoint mlx-lm writes (every `--save-every` and at the end). On SIGTERM it stops between
    steps; mlx-lm then writes the adapter as it stands, so the step reached is saved, not lost.
    mlx-lm's own report goes to stderr: stdout is the engine's.

    Each loss mlx-lm reports is a {"loss": x, "iteration": step} line (or "val_loss"), x "nan",
    "inf" or "-inf" when it is not finite; the first that is not stops the train before its next
    step and the answer says {"diverged": {"iteration", "loss"}} (Dec 3). A float16 base is
    trained in bfloat16 (`train_dtype`), said in a {"dtype": "bfloat16", "was": "float16"} line.

    The validation loss is read here, not by mlx-lm (Dec 3): mlx-lm 0.32.2 reads it at the top of
    step k, on the weights of step k-1, so its read never scores the weights a save writes. Here
    it is read after step k, on the very weights saved at k: every `--steps-per-eval` steps (the
    engine sets it to `--save-every`) and once more at the end of a train that ran to its last
    step, as a {"val_loss": x, "iteration": step} line just before that step's {"saved"} line.
    `--val-batches` caps the batches read (-1, or a cap over the set, reads all of it); a cap
    under the set reads the same evenly spaced examples every time, so the reads compare. A stop
    during a read drops it. Each training loss line also carries `tokens_per_second` (the train's
    tokens over its training time so far), `trained_tokens` and `peak_memory` (GB), as mlx-lm says.
    """
    rid = request.get("id")
    argv = request.get("args")
    lora_args(argv)
    start = request.get("start", 0)
    of = request.get("of")
    if not isinstance(start, int) or start < 0:
        raise ValueError("start is a whole number")

    import mlx_lm.lora as lora
    from mlx_lm.tuner import trainer

    args = vars(lora.build_parser().parse_args(argv))
    for k, v in lora.CONFIG_DEFAULTS.items():
        if args.get(k) is None:
            args[k] = v
    params = lora_parameters(request.get("lora_parameters"))
    if params is not None:
        args["lora_parameters"] = params
    iters = int(args["iters"])
    save_every = int(args["save_every"])
    eval_every = int(args["steps_per_eval"])
    val_batches = int(args["val_batches"])
    if not isinstance(of, int) or of < start + iters:
        raise ValueError("of is at least start plus --iters")
    out = sys.stdout
    done = [0]
    last_saved = [None]
    # the first loss that is not finite: the train stops before its next step (Dec 3)
    diverged = [None]

    def line(obj):
        print(json.dumps(obj), file=out, flush=True)

    # what a validation read needs, from mlx-lm's own call to train: the model, the set, its batch size and loss
    held = {}
    # the tokens and training seconds so far, from mlx-lm's reports: tokens per second over the whole train
    pace = {"seconds": 0.0, "tokens": 0}

    def val_set(dataset):
        n = len(dataset) if dataset is not None else 0
        want = val_batches * held["batch_size"]
        if val_batches < 0 or want >= n:
            return dataset
        # the same evenly spaced examples at every read
        return Subset(dataset, [i * n // want for i in range(want)])

    def validate(k):
        """The validation loss of the weights after step k, as a line; nothing when there is no set or a stop comes."""
        dataset = held.get("val")
        if dataset is None or not len(dataset) or stopping():
            return

        def read(*a, **kw):
            for batch in trainer.iterate_batches(*a, **kw):
                if stopping():
                    return
                yield batch

        extra = {"loss": held["loss"]} if held.get("loss") is not None else {}
        v = trainer.evaluate(
            model=held["model"], dataset=dataset, batch_size=held["batch_size"], num_batches=-1,
            max_seq_length=held["max_seq_length"], iterate_batches=read, **extra,
        )
        held["model"].train()
        if not stopping():
            report("val_loss", v, start + k)

    def note_saved(k):
        if last_saved[0] != k:
            last_saved[0] = k
            line({"id": rid, "saved": start + k})

    def batches(*a, **kw):
        # the validation passes read batches too, without loop: those are not steps
        if not kw.get("loop"):
            yield from trainer.iterate_batches(*a, **kw)
            return
        # Asked for batch k+1 only once step k (and its save, if due) is done. A batch handed out
        # is always trained on: the stop is read before it, never after.
        for batch in trainer.iterate_batches(*a, **kw):
            if done[0] > 0:
                line({"id": rid, "step": start + done[0], "of": of})
                if done[0] % eval_every == 0 and diverged[0] is None:
                    validate(done[0])
                if done[0] % save_every == 0:
                    note_saved(done[0])
            if stopping() or diverged[0] is not None:
                return
            done[0] += 1
            yield batch

    def speed(info):
        # mlx-lm's tokens_per_second is its report's own window; trained_tokens counts the whole train
        out = {}
        tps, total, peak = info.get("tokens_per_second"), info.get("trained_tokens"), info.get("peak_memory")
        if isinstance(total, (int, float)) and isinstance(tps, (int, float)) and math.isfinite(tps) and tps > 0:
            more = total - pace["tokens"]
            if more > 0:
                pace["seconds"] += more / tps
                pace["tokens"] = total
            if pace["seconds"] > 0:
                out["tokens_per_second"] = round(pace["tokens"] / pace["seconds"], 2)
                out["trained_tokens"] = int(pace["tokens"])
        if isinstance(peak, (int, float)) and math.isfinite(peak):
            out["peak_memory"] = round(float(peak), 3)
        return out

    def report(key, value, iteration, more=None):
        v = loss_value(value)
        line({"id": rid, key: v, "iteration": iteration, **(more or {})})
        if isinstance(v, str) and diverged[0] is None:
            diverged[0] = {"iteration": iteration, "loss": v}

    class Losses:
        # mlx-lm reports the training loss every --steps-per-report steps and the validation loss
        # before the first step and every --steps-per-eval; both are counted from `start`
        def on_train_loss_report(self, info):
            report("loss", info["train_loss"], start + int(info["iteration"]), speed(info))

        def on_val_loss_report(self, info):
            report("val_loss", info["val_loss"], start + int(info["iteration"]))

    def train(**kw):
        targs = kw.get("args")
        held.update(
            model=kw.get("model"), loss=kw.get("loss"),
            batch_size=int(getattr(targs, "batch_size", args["batch_size"])),
            max_seq_length=int(getattr(targs, "max_seq_length", args["max_seq_length"])),
        )
        held["val"] = val_set(kw.get("val_dataset"))
        # mlx-lm reads no validation loss of its own: its read scores the step before a save (above)
        out = trainer.train(**{**kw, "val_dataset": None, "iterate_batches": batches, "training_callback": Losses()})
        if done[0] > 0 and done[0] == iters:
            # zip() stops on the last step without asking for another batch: its line is written here
            line({"id": rid, "step": start + done[0], "of": of})
            # the last step's weights, which mlx-lm has just written, are read before their saved line
            if diverged[0] is None:
                validate(done[0])
        return out

    def load(*a, **kw):
        loaded = real_load(*a, **kw)
        was = train_dtype(loaded[0])
        if was is not None:
            line({"id": rid, "dtype": "bfloat16", "was": was})
        return loaded

    real_train = lora.train
    real_load = lora.load
    lora.train = train
    lora.load = load
    try:
        with contextlib.redirect_stdout(sys.stderr):
            lora.run(types.SimpleNamespace(**args))
    finally:
        lora.train = real_train
        lora.load = real_load
    # mlx-lm writes adapters.safetensors once more as it ends, the step reached
    note_saved(done[0])
    adapter = os.path.join(args["adapter_path"], "adapters.safetensors")
    result = {"step": start + done[0], "of": of, "stopped": stopping(), "adapter": adapter}
    if diverged[0] is not None:
        # the adapter mlx-lm wrote last holds the weights it diverged to; the engine keeps the last finite one
        result["diverged"] = diverged[0]
    return result


class Subset:
    """Some of a dataset's examples, by index: what mlx-lm's iterate_batches reads as a dataset."""

    def __init__(self, dataset, indices):
        self.dataset = dataset
        self.indices = list(indices)

    def __len__(self):
        return len(self.indices)

    def __getitem__(self, i):
        return self.dataset[self.indices[i]]


HF_REPO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*$")
SHA = re.compile(r"^[0-9a-f]{40}$")


def download_base(request):
    """The base model, on his click only (Decision 6): snapshot_download into `dir`/.part, moved
    into `dir` only once it is complete, so a half download is never taken for the model and the
    next click resumes it from the files already there. Never with his login (token=False,
    and the engine sets HF_TOKEN empty), never over xet (HF_HUB_DISABLE_XET=1), and only through
    the engine's proxy (HTTPS_PROXY), which allows the Hugging Face hosts alone."""
    repo = request.get("repo")
    dest = request.get("dir")
    if not isinstance(repo, str) or not HF_REPO.match(repo) or ".." in repo:
        raise ValueError("repo is a Hugging Face model name")
    if not isinstance(dest, str) or not os.path.isabs(dest):
        raise ValueError("dir is an absolute path")
    revision = request.get("revision")
    if revision is not None and (not isinstance(revision, str) or not SHA.match(revision)):
        raise ValueError("revision is a 40-hex commit sha")
    if os.environ.get("HF_HUB_OFFLINE"):
        raise RuntimeError("HF_HUB_OFFLINE is set: only the engine's download command may reach the network")
    from huggingface_hub import snapshot_download

    part = os.path.join(dest, ".part")
    os.makedirs(part, exist_ok=True)
    with contextlib.redirect_stdout(sys.stderr):
        if revision is None:
            snapshot_download(repo_id=repo, local_dir=part, token=False)
        else:
            snapshot_download(repo_id=repo, local_dir=part, token=False, revision=revision)
    if not os.path.exists(os.path.join(part, "config.json")):
        raise RuntimeError("the download has no config.json")
    # the hub's bookkeeping for resuming stays behind; config.json goes in last, as it is what says ready
    shutil.rmtree(os.path.join(part, ".cache"), ignore_errors=True)
    names = sorted(os.listdir(part), key=lambda n: n == "config.json")
    for name in names:
        target = os.path.join(dest, name)
        if os.path.isdir(target) and not os.path.islink(target):
            shutil.rmtree(target)
        os.replace(os.path.join(part, name), target)
    os.rmdir(part)
    return {"dir": dest} if revision is None else {"dir": dest, "revision": revision}


def merge_adapters(request):
    """Crosses two or three adapters of one base into a child adapter (breed.py, the breeding spec 1.4).

    A {"step", "of"} line per module; SIGTERM stops it between modules, and nothing is written then."""
    import breed  # numpy only, loaded when a merge is asked for

    rid = request.get("id")
    return breed.merge(request, stopping=stopping, progress=lambda step, of: progress(rid, step, of))


def load_tokenizer(model):
    """The base's own tokenizer and chat template, as mlx-lm loads them for a train: no weights are read."""
    from pathlib import Path

    from mlx_lm.utils import load_tokenizer as mlx_load_tokenizer

    return mlx_load_tokenizer(Path(model))


def count_tokens(request, load=None):
    """The tokens each chat example of `files` is in base `model`'s tokenizer and chat template (Dec 7).

    Counted as mlx-lm's ChatDataset makes a train's examples (`apply_chat_template` over the
    messages and any tools), so the engine can leave out an example over the base's
    --max-seq-length rather than have mlx-lm cut it: cut, a prompt that fills the length leaves
    no answer token, the loss is 0/0 and the weights are NaN after that step. Answers
    {"counts": [[n, ...], ...]}, one list per file in order, one count per line that is not
    blank, null for a line that is not a chat example. Reads the files named, writes nothing."""
    model = request.get("model")
    files = request.get("files")
    if not isinstance(model, str) or not os.path.isabs(model):
        raise ValueError("model is an absolute path")
    if not isinstance(files, list) or not files or len(files) > 4 or not all(isinstance(f, str) and os.path.isabs(f) for f in files):
        raise ValueError("files is a list of one to four absolute paths")
    tokenizer = (load or load_tokenizer)(model)
    counts = []
    for path in files:
        per = []
        with open(path, encoding="utf-8") as f:
            for line in f:
                if not line.strip():
                    continue
                try:
                    d = json.loads(line)
                    ids = tokenizer.apply_chat_template(d["messages"], tools=d.get("tools"), return_dict=False)
                    per.append(len(ids))
                except Exception:  # an example the template cannot read is never trained on
                    per.append(None)
        counts.append(per)
    return {"counts": counts}


COMMANDS = {"ping": ping, "sleep": sleep, "train_net": train_net, "predict_net": predict_net, "lora_train": lora_train, "download_base": download_base, "merge_adapters": merge_adapters, "count_tokens": count_tokens}


def answer(line):
    # a line that is not JSON, nests too deep to read, or is not an object is answered, never fatal
    try:
        request = json.loads(line)
        if not isinstance(request, dict):
            raise ValueError("a request is a JSON object")
    except (ValueError, RecursionError) as e:
        return {"id": None, "ok": False, "error": f"not a request: {type(e).__name__}"}
    rid = request.get("id")
    cmd = request.get("cmd")
    if not isinstance(cmd, str):
        return {"id": rid, "ok": False, "error": "a request's cmd is a string"}
    command = COMMANDS.get(cmd)
    if command is None:
        return {"id": rid, "ok": False, "error": f"unknown command: {cmd}"}
    try:
        return {"id": rid, "ok": True, **command(request)}
    except Exception as e:  # one failed request never ends the process
        return {"id": rid, "ok": False, "error": f"{type(e).__name__}: {e}"}


def main(argv):
    if argv[1:] == ["ping"]:
        print(json.dumps(ping({})), flush=True)
        return 0
    if argv[1:]:
        print("usage: school.py [ping]", file=sys.stderr)
        return 2
    signal.signal(signal.SIGTERM, on_sigterm)
    # bytes, decoded line by line, so a line that is not UTF-8 is answered rather than ending the loop
    for raw in sys.stdin.buffer:
        line = raw.decode("utf-8", errors="replace")
        if line.strip():
            print(json.dumps(answer(line)), flush=True)
        if stopping():
            return 0
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
