"""The trainer's own tests (Phase 4). Run by `npm run test:trainer`, never by `npm test`:
offline (HF_HUB_OFFLINE=1), on synthetic data under a temp dir, writing no bytecode."""
import importlib.metadata
import json
import math
import os
import platform
import random
import signal
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCHOOL = os.path.join(HERE, "school.py")


def version(dist):
    try:
        return importlib.metadata.version(dist)
    except importlib.metadata.PackageNotFoundError:
        return None


def env():
    with_offline = dict(os.environ)
    with_offline.update({"HF_HUB_OFFLINE": "1", "PYTHONDONTWRITEBYTECODE": "1"})
    return with_offline


class Ping(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def expected(self):
        return {"pong": True, "python": platform.python_version(), "arch": platform.machine(), "mlx": version("mlx"), "mlx_lm": version("mlx-lm")}

    def test_ping_answers_pong_with_the_versions(self):
        out = subprocess.run([sys.executable, SCHOOL, "ping"], capture_output=True, text=True, cwd=self.tmp.name, env=env(), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(json.loads(out.stdout), self.expected())

    def test_the_line_loop_answers_each_request_by_its_id_and_refuses_an_unknown_one(self):
        lines = "\n".join([json.dumps({"id": 1, "cmd": "ping"}), "not json", json.dumps({"id": 2, "cmd": "fly"})]) + "\n"
        out = subprocess.run([sys.executable, SCHOOL], input=lines, capture_output=True, text=True, cwd=self.tmp.name, env=env(), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        replies = [json.loads(l) for l in out.stdout.splitlines() if l.strip()]
        self.assertEqual(replies[0], {"id": 1, "ok": True, **self.expected()})
        self.assertEqual(replies[1]["ok"], False)
        self.assertIsNone(replies[1]["id"])
        self.assertEqual(replies[2], {"id": 2, "ok": False, "error": "unknown command: fly"})
        self.assertEqual(len(replies), 3)

    def loop(self, data):
        out = subprocess.run([sys.executable, SCHOOL], input=data, capture_output=True, cwd=self.tmp.name, env=env(), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr.decode("utf-8", "replace"))
        return [json.loads(l) for l in out.stdout.decode("utf-8").splitlines() if l.strip()]

    def test_bad_input_gets_an_error_reply_and_the_process_keeps_answering(self):
        nested = "[" * 100_000 + "]" * 100_000
        data = b"\n".join([
            json.dumps({"id": 1, "cmd": []}).encode(),
            json.dumps({"id": 2, "cmd": {"a": 1}}).encode(),
            nested.encode(),
            b'{"id": 3, "cmd": "\xff\xfe"}',
            b"\xff\xfe not even json",
            json.dumps({"id": 4, "cmd": "ping"}).encode(),
        ]) + b"\n"
        replies = self.loop(data)
        self.assertEqual(len(replies), 6)
        for r in replies[:5]:
            self.assertEqual(r["ok"], False, r)
            self.assertIn("error", r)
        self.assertEqual(replies[0]["id"], 1)
        self.assertEqual(replies[1]["id"], 2)
        self.assertEqual(replies[3]["id"], 3)
        self.assertEqual(replies[5], {"id": 4, "ok": True, **self.expected()})


class Sleep(unittest.TestCase):
    """The `sleep` test command: steps it reports as it goes, and what it does when the engine's gate closes."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def test_sleep_reports_each_step_and_saves_the_last(self):
        out_path = os.path.join(self.tmp.name, "last.json")
        req = json.dumps({"id": 5, "cmd": "sleep", "seconds": 0.2, "steps": 2, "out": out_path}) + "\n"
        out = subprocess.run([sys.executable, SCHOOL], input=req, capture_output=True, text=True, cwd=self.tmp.name, env=env(), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        lines = [json.loads(l) for l in out.stdout.splitlines() if l.strip()]
        self.assertEqual(lines[0], {"id": 5, "step": 1, "of": 2})
        self.assertEqual(lines[1], {"id": 5, "step": 2, "of": 2})
        self.assertEqual(lines[2], {"id": 5, "saved": 2})
        self.assertEqual(lines[3], {"id": 5, "ok": True, "step": 2, "of": 2, "stopped": False})
        with open(out_path) as f:
            self.assertEqual(json.load(f), {"step": 2, "of": 2})

    def test_school_py_on_sigterm_writes_its_last_step_and_exits_0(self):
        out_path = os.path.join(self.tmp.name, "last.json")
        req = json.dumps({"id": 9, "cmd": "sleep", "seconds": 60, "steps": 600, "out": out_path}) + "\n"
        p = subprocess.Popen([sys.executable, SCHOOL], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=self.tmp.name, env=env())
        try:
            p.stdin.write(req)
            p.stdin.flush()
            first = json.loads(p.stdout.readline())
            self.assertEqual(first, {"id": 9, "step": 1, "of": 600})
            p.send_signal(signal.SIGTERM)
            stdout, stderr = p.communicate(timeout=20)
        finally:
            if p.poll() is None:
                p.kill()
        self.assertEqual(p.returncode, 0, stderr)
        lines = [json.loads(l) for l in stdout.splitlines() if l.strip()]
        reply = lines[-1]
        self.assertEqual(reply["id"], 9)
        self.assertTrue(reply["ok"])
        self.assertTrue(reply["stopped"])
        self.assertGreaterEqual(reply["step"], 1)
        self.assertLess(reply["step"], 600)
        self.assertEqual(lines[-2], {"id": 9, "saved": reply["step"]})
        with open(out_path) as f:
            self.assertEqual(json.load(f), {"step": reply["step"], "of": 600})


PARITY = os.path.join(HERE, "..", "test", "fixtures", "net-parity.json")


def synthetic_rows(n, seed):
    """`n` rows of three standard normal columns, y = x0 > 0, an hour apart, oldest first."""
    rng = random.Random(seed)
    rows = []
    for i in range(n):
        x = [rng.gauss(0, 1), rng.gauss(0, 1), rng.gauss(0, 1)]
        at = f"2026-01-{1 + i // 24:02d}T{i % 24:02d}:00:00.000Z"
        rows.append({"id": f"r{i}", "at": at, "x": x, "y": 1 if x[0] > 0 else 0, "weight": 1, "source": "real"})
    return rows


def write_rows(path, rows):
    with open(path, "w") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")


class Nets(unittest.TestCase):
    """`train_net` and `predict_net` (ruling 8): one hidden layer of exact GELU, standardised features."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def run_school(self, *requests):
        data = "".join(json.dumps(r) + "\n" for r in requests)
        out = subprocess.run([sys.executable, SCHOOL], input=data, capture_output=True, text=True, cwd=self.tmp.name, env=env(), timeout=300)
        self.assertEqual(out.returncode, 0, out.stderr)
        return [json.loads(l) for l in out.stdout.splitlines() if l.strip()]

    def train(self, rows, out_name, seed=1, **extra):
        rows_path = os.path.join(self.tmp.name, out_name + ".rows.jsonl")
        out_path = os.path.join(self.tmp.name, out_name + ".json")
        write_rows(rows_path, rows)
        lines = self.run_school({"id": 1, "cmd": "train_net", "net": "taste", "rows_path": rows_path, "out_path": out_path, "seed": seed, **extra})
        reply = lines[-1]
        self.assertTrue(reply["ok"], reply)
        return out_path, lines

    def test_train_net_learns_y_is_x0_above_0_on_400_synthetic_rows_to_held_out_brier_under_0_05(self):
        rows = synthetic_rows(400, seed=7)
        train, held = rows[:300], rows[300:]
        out_path, lines = self.train(train, "taste", features=["x0", "x1", "x2"])
        reply = lines[-1]
        self.assertFalse(reply["stopped"])
        self.assertLessEqual(reply["epochs"], 300)
        saves = [l["saved"] for l in lines if "saved" in l]
        self.assertGreaterEqual(len(saves), 1)
        self.assertEqual(saves[-1], reply["epochs"])
        with open(out_path) as f:
            weights = json.load(f)
        self.assertEqual(weights["net"], "taste")
        self.assertEqual(weights["version"], 1)
        self.assertEqual(weights["features"], ["x0", "x1", "x2"])
        self.assertEqual(weights["out"], "sigmoid")
        self.assertEqual([len(weights["layers"][0]["W"]), len(weights["layers"][0]["W"][0]), len(weights["layers"][0]["b"])], [16, 3, 16])
        self.assertEqual([len(weights["layers"][1]["W"]), len(weights["layers"][1]["W"][0]), len(weights["layers"][1]["b"])], [1, 16, 1])

        predicted = self.run_school({"id": 2, "cmd": "predict_net", "weights_path": out_path, "x": [r["x"] for r in held]})[-1]
        self.assertTrue(predicted["ok"], predicted)
        brier = sum((p - r["y"]) ** 2 for p, r in zip(predicted["y"], held)) / len(held)
        self.assertLess(brier, 0.05)

    def test_train_net_with_the_same_seed_writes_the_same_weights(self):
        rows = synthetic_rows(120, seed=3)
        a, _ = self.train(rows, "a")
        b, _ = self.train(rows, "b")
        with open(a) as fa, open(b) as fb:
            self.assertEqual(json.load(fa), json.load(fb))

    def test_the_cost_head_is_linear(self):
        rows = [{**r, "y": 2.0 * r["x"][0] + 1.0} for r in synthetic_rows(120, seed=4)]
        rows_path = os.path.join(self.tmp.name, "cost.jsonl")
        out_path = os.path.join(self.tmp.name, "cost.json")
        write_rows(rows_path, rows)
        reply = self.run_school({"id": 1, "cmd": "train_net", "net": "appraiser-cost", "rows_path": rows_path, "out_path": out_path, "seed": 1})[-1]
        self.assertTrue(reply["ok"], reply)
        with open(out_path) as f:
            self.assertEqual(json.load(f)["out"], "linear")
        y = self.run_school({"id": 2, "cmd": "predict_net", "weights_path": out_path, "x": [1.0, 0.0, 0.0]})[-1]["y"]
        self.assertAlmostEqual(y, 3.0, delta=0.5)

    def test_train_net_refuses_bad_requests_and_keeps_answering(self):
        rows_path = os.path.join(self.tmp.name, "rows.jsonl")
        write_rows(rows_path, synthetic_rows(20, seed=1))
        out_path = os.path.join(self.tmp.name, "w.json")
        replies = self.run_school(
            {"id": 1, "cmd": "train_net", "net": "oracle", "rows_path": rows_path, "out_path": out_path, "seed": 1},
            {"id": 2, "cmd": "train_net", "net": "taste", "rows_path": os.path.join(self.tmp.name, "none.jsonl"), "out_path": out_path, "seed": 1},
            {"id": 3, "cmd": "train_net", "net": "taste", "rows_path": rows_path, "out_path": out_path, "seed": 1, "features": ["only one"]},
            {"id": 4, "cmd": "predict_net", "weights_path": out_path, "x": [0, 0, 0]},
            {"id": 5, "cmd": "ping"},
        )
        self.assertEqual([r["ok"] for r in replies], [False, False, False, False, True])
        self.assertFalse(os.path.exists(out_path))

    def test_train_net_stopping_between_epochs_writes_the_best_so_far_and_says_stopped(self):
        import nets

        rows_path = os.path.join(self.tmp.name, "rows.jsonl")
        out_path = os.path.join(self.tmp.name, "w.json")
        write_rows(rows_path, synthetic_rows(120, seed=5))
        calls, saves = [0], []

        def stop_after_5():
            calls[0] += 1
            return calls[0] > 5

        reply = nets.train_net({"net": "taste", "rows_path": rows_path, "out_path": out_path, "seed": 1}, stopping=stop_after_5, saved=saves.append)
        self.assertTrue(reply["stopped"])
        self.assertEqual(reply["epochs"], 5)
        self.assertEqual(saves, [5])
        with open(out_path) as f:
            self.assertEqual(len(json.load(f)["layers"]), 2)

    def test_a_zero_weight_row_has_no_effect(self):
        rows = synthetic_rows(120, seed=6)
        a, _ = self.train(rows, "a")
        # a row in the middle, labelled against the rule, weighing nothing; 121 rows still hold out the newest 18
        odd = {**rows[50], "id": "odd", "x": [-3.0, 4.0, -5.0], "y": 1, "weight": 0}
        b, _ = self.train(rows[:51] + [odd] + rows[51:], "b")
        with open(a) as fa, open(b) as fb:
            wa, wb = json.load(fa), json.load(fb)
        flat = lambda w: w["norm"]["mean"] + w["norm"]["std"] + [v for l in w["layers"] for row in l["W"] for v in row] + [v for l in w["layers"] for v in l["b"]]
        for p, q in zip(flat(wa), flat(wb)):
            self.assertAlmostEqual(p, q, delta=1e-5)

    def test_the_held_out_slice_is_the_newest_round_15_percent_of_rows(self):
        import nets

        for n in (10, 50, 120, 400):
            rows = synthetic_rows(n, seed=n)
            shuffled = list(rows)
            random.Random(1).shuffle(shuffled)
            fit, val = nets.split(shuffled)
            k = max(1, round(0.15 * n))
            self.assertEqual([r["id"] for r in val], [r["id"] for r in rows[n - k:]])
            self.assertEqual([r["id"] for r in fit], [r["id"] for r in rows[: n - k]])
        rows_path = os.path.join(self.tmp.name, "rows.jsonl")
        write_rows(rows_path, synthetic_rows(120, seed=2))
        reply = nets.train_net({"net": "taste", "rows_path": rows_path, "out_path": os.path.join(self.tmp.name, "w.json"), "seed": 1})
        self.assertEqual(reply["rows"], {"fit": 102, "val": 18})

    def test_best_epoch_is_within_the_run_and_the_written_weights_are_the_best(self):
        import nets

        rows = synthetic_rows(200, seed=9)
        for r in rows[::3]:
            r["y"] = 1 - r["y"]  # noisy labels, so the held-out loss turns and training stops early
        out_path, lines = self.train(rows, "best")
        reply = lines[-1]
        self.assertGreaterEqual(reply["best_epoch"], 1)
        self.assertLessEqual(reply["best_epoch"], reply["epochs"])
        if reply["epochs"] < 300:
            self.assertEqual(reply["epochs"] - reply["best_epoch"], nets.PATIENCE)
        _, val = nets.split([{**r, "x": [float(v) for v in r["x"]]} for r in rows])
        ys = self.run_school({"id": 2, "cmd": "predict_net", "weights_path": out_path, "x": [r["x"] for r in val]})[-1]["y"]
        bce = -sum(r["y"] * math.log(p) + (1 - r["y"]) * math.log(1 - p) for p, r in zip(ys, val)) / len(val)
        self.assertAlmostEqual(bce, reply["val_loss"], delta=1e-5)

    def test_a_checkpoint_on_the_last_epoch_is_saved_once(self):
        import nets

        rows_path = os.path.join(self.tmp.name, "rows.jsonl")
        write_rows(rows_path, synthetic_rows(60, seed=8))
        saves = []
        calls = [0]

        def stop_after_50():
            calls[0] += 1
            return calls[0] > 50

        reply = nets.train_net({"net": "taste", "rows_path": rows_path, "out_path": os.path.join(self.tmp.name, "w.json"), "seed": 1}, stopping=stop_after_50, saved=saves.append)
        if reply["epochs"] == 50:
            self.assertEqual(saves, [50])
        self.assertEqual(len(saves), len(set(saves)))

    def test_training_that_goes_non_finite_raises_and_writes_no_weights(self):
        rows = [{**r, "y": 1e30 * (1 + r["x"][0])} for r in synthetic_rows(60, seed=1)]
        rows_path = os.path.join(self.tmp.name, "huge.jsonl")
        out_path = os.path.join(self.tmp.name, "huge.json")
        write_rows(rows_path, rows)
        reply = self.run_school({"id": 1, "cmd": "train_net", "net": "appraiser-cost", "rows_path": rows_path, "out_path": out_path, "seed": 1})[-1]
        self.assertFalse(reply["ok"])
        self.assertIn("non-finite", reply["error"])
        self.assertFalse(os.path.exists(out_path))
        self.assertFalse(os.path.exists(out_path + ".part"))

    def test_predict_net_reproduces_net_parity_json(self):
        with open(PARITY) as f:
            fixture = json.load(f)
        weights_path = os.path.join(self.tmp.name, "parity.json")
        with open(weights_path, "w") as f:
            json.dump(fixture["weights"], f)
        reply = self.run_school({"id": 1, "cmd": "predict_net", "weights_path": weights_path, "x": fixture["x"]})[-1]
        self.assertTrue(reply["ok"], reply)
        self.assertEqual(len(reply["y"]), 20)
        for got, want in zip(reply["y"], fixture["y"]):
            self.assertAlmostEqual(got, want, delta=1e-5)


if __name__ == "__main__":
    unittest.main()


def build_tiny_qwen(path, layers=2, dtype=None):
    """A random Qwen2-shaped model with `layers` layers and a byte-level tokenizer with a chat
    template, written from a config into `path`. Nothing is downloaded: every weight is random.
    `dtype` ("float16") saves its weights in that type, as mlx-community's 4-bit Qwen2.5 holds its
    scales, biases and norms."""
    import mlx.core as mx
    from mlx.utils import tree_flatten
    from mlx_lm.models import qwen2
    from tokenizers import AddedToken, Tokenizer, decoders, models, pre_tokenizers

    os.makedirs(path, exist_ok=True)
    vocab = {c: i for i, c in enumerate(sorted(pre_tokenizers.ByteLevel.alphabet()))}
    specials = ["<|im_start|>", "<|im_end|>", "<|endoftext|>"]
    for s in specials:
        vocab[s] = len(vocab)
    tok = Tokenizer(models.BPE(vocab=vocab, merges=[]))
    tok.pre_tokenizer = pre_tokenizers.ByteLevel(add_prefix_space=False)
    tok.decoder = decoders.ByteLevel()
    tok.add_special_tokens([AddedToken(s, special=True) for s in specials])
    tok.save(os.path.join(path, "tokenizer.json"))
    template = (
        "{% for m in messages %}<|im_start|>{{ m['role'] }}\n{{ m['content'] }}<|im_end|>\n{% endfor %}"
        "{% if add_generation_prompt %}<|im_start|>assistant\n{% endif %}"
    )
    with open(os.path.join(path, "tokenizer_config.json"), "w") as f:
        json.dump({"tokenizer_class": "PreTrainedTokenizerFast", "eos_token": "<|im_end|>", "pad_token": "<|endoftext|>", "chat_template": template, "model_max_length": 4096}, f)
    config = {
        "model_type": "qwen2", "hidden_size": 64, "num_hidden_layers": layers, "intermediate_size": 128,
        "num_attention_heads": 4, "num_key_value_heads": 2, "rms_norm_eps": 1e-6, "vocab_size": 320,
        "rope_theta": 10000.0, "tie_word_embeddings": True, "max_position_embeddings": 4096,
    }
    with open(os.path.join(path, "config.json"), "w") as f:
        json.dump(config, f)
    mx.random.seed(0)
    model = qwen2.Model(qwen2.ModelArgs.from_dict(config))
    if dtype is not None:
        model.set_dtype(getattr(mx, dtype))
    mx.save_safetensors(os.path.join(path, "model.safetensors"), dict(tree_flatten(model.parameters())))


def write_chats(path, n, seed):
    """`n` chats in the LoRA data shape (system, user, assistant), as the engine writes them."""
    rng = random.Random(seed)
    with open(path, "w") as f:
        for i in range(n):
            word = "".join(rng.choice("abcdef") for _ in range(6))
            messages = [
                {"role": "system", "content": "Reply with JSON only."},
                {"role": "user", "content": f"A change to acme/widgets was asked for:\nRename {word}.\n\nMake the change to the source."},
                {"role": "assistant", "content": json.dumps({"action": "answer", "answer": {"edits": [{"file": "src/a.ts", "find": word, "replace": word.upper()}]}})},
            ]
            f.write(json.dumps({"messages": messages}) + "\n")


class LoraTrain(unittest.TestCase):
    """lora_train on a tiny random Qwen-shaped model built here from a config; never a download."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = os.path.join(self.tmp.name, "base")
        self.data = os.path.join(self.tmp.name, "data")
        self.adapters = os.path.join(self.tmp.name, "adapters")
        build_tiny_qwen(self.base)
        os.makedirs(self.data)
        write_chats(os.path.join(self.data, "train.jsonl"), 8, 1)
        write_chats(os.path.join(self.data, "valid.jsonl"), 2, 2)

    def tearDown(self):
        self.tmp.cleanup()

    def args(self, iters, resume=False, lr="1e-5", base=None):
        a = [
            "--model", base or self.base, "--train", "--data", self.data,
            "--fine-tune-type", "lora", "--num-layers", "2", "--batch-size", "2", "--iters", str(iters),
            "--learning-rate", lr, "--max-seq-length", "256", "--mask-prompt", "--grad-checkpoint",
            "--save-every", "2", "--steps-per-eval", "2", "--val-batches", "-1", "--steps-per-report", "1", "--adapter-path", self.adapters,
        ]
        if resume:
            a += ["--resume-adapter-file", os.path.join(self.adapters, "adapters.safetensors")]
        return a

    def run_lines(self, request):
        out = subprocess.run([sys.executable, SCHOOL], input=json.dumps(request) + "\n", capture_output=True, text=True, cwd=self.tmp.name, env=env(), timeout=300)
        self.assertEqual(out.returncode, 0, out.stderr)
        # stdout carries our JSON lines alone: mlx-lm's own report goes to stderr
        return [json.loads(l) for l in out.stdout.splitlines() if l.strip()]

    def test_lora_train_on_a_two_layer_random_qwen_shaped_model_built_from_a_config_writes_adapters_and_step_lines(self):
        lines = self.run_lines({"id": 3, "cmd": "lora_train", "args": self.args(4), "start": 0, "of": 4})
        reply = lines[-1]
        self.assertEqual(reply, {"id": 3, "ok": True, "step": 4, "of": 4, "stopped": False, "adapter": os.path.join(self.adapters, "adapters.safetensors")})
        self.assertEqual([l for l in lines if "step" in l and "ok" not in l], [{"id": 3, "step": s, "of": 4} for s in (1, 2, 3, 4)])
        self.assertEqual([l["saved"] for l in lines if "saved" in l], [2, 4])
        for name in ("adapters.safetensors", "0000002_adapters.safetensors", "0000004_adapters.safetensors", "adapter_config.json"):
            self.assertTrue(os.path.exists(os.path.join(self.adapters, name)), name)
        with open(os.path.join(self.adapters, "adapter_config.json")) as f:
            config = json.load(f)
        # what loading the adapter later needs to rebuild its layers
        self.assertEqual((config["fine_tune_type"], config["num_layers"], config["lora_parameters"]["rank"]), ("lora", 2, 8))

        # a resume from step 2 of 4 runs the remaining 2 from the saved adapter, counting on from 2
        again = self.run_lines({"id": 4, "cmd": "lora_train", "args": self.args(2, resume=True), "start": 2, "of": 4})
        self.assertEqual(again[-1]["ok"], True, again[-1])
        self.assertEqual(again[-1]["step"], 4)
        self.assertEqual([l["step"] for l in again if "step" in l and "ok" not in l], [3, 4])
        self.assertEqual([l["saved"] for l in again if "saved" in l], [4])

    def test_lora_train_on_sigterm_saves_the_step_it_reached_and_says_stopped(self):
        req = {"id": 7, "cmd": "lora_train", "args": self.args(100000), "start": 0, "of": 100000}
        p = subprocess.Popen([sys.executable, SCHOOL], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=self.tmp.name, env=env())
        try:
            p.stdin.write(json.dumps(req) + "\n")
            p.stdin.flush()
            # the validation and training loss lines come before the first progress line
            first = json.loads(p.stdout.readline())
            while "step" not in first:
                first = json.loads(p.stdout.readline())
            self.assertEqual(first, {"id": 7, "step": 1, "of": 100000})
            p.send_signal(signal.SIGTERM)
            stdout, stderr = p.communicate(timeout=120)
        finally:
            if p.poll() is None:
                p.kill()
        self.assertEqual(p.returncode, 0, stderr)
        lines = [json.loads(l) for l in stdout.splitlines() if l.strip()]
        reply = lines[-1]
        self.assertTrue(reply["ok"], reply)
        self.assertTrue(reply["stopped"])
        self.assertLess(reply["step"], 100000)
        self.assertEqual(lines[-2], {"id": 7, "saved": reply["step"]}, "the step it stopped at is on disk")
        self.assertTrue(os.path.exists(os.path.join(self.adapters, "adapters.safetensors")))

    def test_lora_train_reports_the_loss_of_every_step_and_the_validation_loss_of_each_save(self):
        lines = self.run_lines({"id": 5, "cmd": "lora_train", "args": self.args(4), "start": 0, "of": 4})
        self.assertTrue(lines[-1]["ok"], lines[-1])
        self.assertNotIn("diverged", lines[-1])
        losses = [l for l in lines if "loss" in l]
        self.assertEqual([l["iteration"] for l in losses], [1, 2, 3, 4])
        self.assertTrue(all(isinstance(l["loss"], float) and math.isfinite(l["loss"]) for l in losses), losses)
        self.assertTrue(all(l["tokens_per_second"] > 0 and l["peak_memory"] > 0 for l in losses), losses)
        vals = [l for l in lines if "val_loss" in l]
        self.assertEqual([l["iteration"] for l in vals], [2, 4], "the validation loss of the weights each save writes")
        self.assertTrue(all(math.isfinite(l["val_loss"]) for l in vals))
        # each read comes just before its step's saved line
        for v in vals:
            self.assertEqual(lines[lines.index(v) + 1], {"id": 5, "saved": v["iteration"]})

    def test_lora_train_stops_at_the_first_loss_that_is_not_finite_and_says_it_diverged(self):
        # a learning rate this size sends the weights to inf within a step or two: the loss goes NaN
        lines = self.run_lines({"id": 6, "cmd": "lora_train", "args": self.args(40, lr="1e30"), "start": 0, "of": 40})
        reply = lines[-1]
        self.assertTrue(reply["ok"], reply)
        bad = [l for l in lines if isinstance(l.get("loss"), str)]
        self.assertEqual(len(bad), 1, "it stops at the first loss that is not finite")
        self.assertIn(bad[0]["loss"], ("nan", "inf", "-inf"))
        self.assertEqual(reply["diverged"], {"iteration": bad[0]["iteration"], "loss": bad[0]["loss"]})
        self.assertEqual(reply["step"], bad[0]["iteration"], "no step is trained after it")
        self.assertLess(reply["step"], 40)
        # every line is JSON the engine can read: NaN is never written bare
        self.assertFalse(any(isinstance(v, float) and not math.isfinite(v) for l in lines for v in l.values()))

    def test_a_float16_base_trains_in_bfloat16(self):
        # mlx-community's Qwen2.5-Coder-7B-Instruct-4bit holds its scales, biases and norms in float16;
        # lora-66f6304a trained on it went NaN between steps 50 and 100 (Dec 3)
        base16 = os.path.join(self.tmp.name, "base16")
        build_tiny_qwen(base16, dtype="float16")
        sys.path.insert(0, HERE)
        try:
            import school
            import mlx.core as mx
            from mlx.utils import tree_flatten
            from mlx_lm.utils import load
        finally:
            sys.path.remove(HERE)
        model, _ = load(base16)
        self.assertIn(mx.float16, {v.dtype for _, v in tree_flatten(model.parameters())})
        self.assertEqual(school.train_dtype(model), "float16")
        dtypes = {v.dtype for _, v in tree_flatten(model.parameters())}
        self.assertNotIn(mx.float16, dtypes)
        self.assertIn(mx.bfloat16, dtypes)
        self.assertIsNone(school.train_dtype(model), "a model with no float16 weight is left alone")

        lines = self.run_lines({"id": 8, "cmd": "lora_train", "args": self.args(4, base=base16), "start": 0, "of": 4})
        self.assertTrue(lines[-1]["ok"], lines[-1])
        self.assertIn({"id": 8, "dtype": "bfloat16", "was": "float16"}, lines)
        self.assertTrue(all(math.isfinite(l["loss"]) for l in lines if "loss" in l))

    def test_lora_train_refuses_a_flag_the_engine_never_sends(self):
        for extra in (["--report-to", "wandb"], ["--config", "x.yaml"], ["--test"]):
            lines = self.run_lines({"id": 1, "cmd": "lora_train", "args": self.args(2) + extra, "start": 0, "of": 2})
            self.assertEqual(lines[-1]["ok"], False, extra)
            self.assertIn("not allowed", lines[-1]["error"])
        self.assertFalse(os.path.exists(os.path.join(self.adapters, "adapters.safetensors")))


class DownloadBase(unittest.TestCase):
    """download_base reaches the network only through the engine's proxy, so here it is only refused."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def test_download_base_refuses_offline_and_a_bad_repo_or_dir_and_reaches_nothing(self):
        dest = os.path.join(self.tmp.name, "base")
        requests = [
            {"id": 1, "cmd": "download_base", "repo": "mlx-community/Qwen2.5-Coder-7B-Instruct-4bit", "dir": dest},
            {"id": 2, "cmd": "download_base", "repo": "../etc", "dir": dest},
            {"id": 3, "cmd": "download_base", "repo": "mlx-community/Qwen2.5-Coder-7B-Instruct-4bit", "dir": "relative/base"},
        ]
        out = subprocess.run([sys.executable, SCHOOL], input="".join(json.dumps(r) + "\n" for r in requests), capture_output=True, text=True, cwd=self.tmp.name, env=env(), timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        replies = [json.loads(l) for l in out.stdout.splitlines() if l.strip()]
        self.assertEqual([r["ok"] for r in replies], [False, False, False])
        self.assertIn("HF_HUB_OFFLINE", replies[0]["error"])
        self.assertFalse(os.path.exists(dest))

    def test_download_base_fills_dir_dot_part_and_moves_it_into_place_only_when_complete(self):
        """In process, with snapshot_download replaced by a stand-in, so nothing is downloaded."""
        import huggingface_hub

        sys.path.insert(0, HERE)
        try:
            import school
        finally:
            sys.path.remove(HERE)
        dest = os.path.join(self.tmp.name, "lora", "base")
        calls = []

        def fake(repo_id, local_dir, token):
            calls.append((repo_id, local_dir, token))
            self.assertFalse(os.path.exists(os.path.join(dest, "config.json")), "nothing is in place while it downloads")
            os.makedirs(os.path.join(local_dir, ".cache", "huggingface"), exist_ok=True)
            for name in ("config.json", "model.safetensors", "tokenizer.json"):
                with open(os.path.join(local_dir, name), "w") as f:
                    f.write("{}")
            return local_dir

        real = huggingface_hub.snapshot_download
        offline = os.environ.pop("HF_HUB_OFFLINE", None)
        huggingface_hub.snapshot_download = fake
        try:
            out = school.download_base({"repo": "mlx-community/Qwen2.5-Coder-7B-Instruct-4bit", "dir": dest})
        finally:
            huggingface_hub.snapshot_download = real
            if offline is not None:
                os.environ["HF_HUB_OFFLINE"] = offline
        self.assertEqual(calls, [("mlx-community/Qwen2.5-Coder-7B-Instruct-4bit", os.path.join(dest, ".part"), False)])
        self.assertEqual(out, {"dir": dest})
        self.assertEqual(sorted(os.listdir(dest)), ["config.json", "model.safetensors", "tokenizer.json"])

    def test_download_base_pins_a_revision_and_refuses_one_that_is_not_a_sha(self):
        """A base of the manifest comes down at its pinned revision, never a moving branch."""
        import huggingface_hub

        sys.path.insert(0, HERE)
        try:
            import school
        finally:
            sys.path.remove(HERE)
        dest = os.path.join(self.tmp.name, "lora", "bases", "b")
        calls = []

        def fake(repo_id, local_dir, token, revision=None):
            calls.append(revision)
            os.makedirs(local_dir, exist_ok=True)
            with open(os.path.join(local_dir, "config.json"), "w") as f:
                f.write("{}")
            return local_dir

        real = huggingface_hub.snapshot_download
        offline = os.environ.pop("HF_HUB_OFFLINE", None)
        huggingface_hub.snapshot_download = fake
        sha = "29efdbab55a161237ab1e432a3abaf6c7ae2b477"
        try:
            with self.assertRaises(ValueError):
                school.download_base({"repo": "mlx-community/Qwen2.5-Coder-14B-Instruct-4bit", "dir": dest, "revision": "main"})
            out = school.download_base({"repo": "mlx-community/Qwen2.5-Coder-14B-Instruct-4bit", "dir": dest, "revision": sha})
        finally:
            huggingface_hub.snapshot_download = real
            if offline is not None:
                os.environ["HF_HUB_OFFLINE"] = offline
        self.assertEqual(calls, [sha])
        self.assertEqual(out, {"dir": dest, "revision": sha})

    def test_a_download_without_config_json_is_never_moved_into_place(self):
        import huggingface_hub

        sys.path.insert(0, HERE)
        try:
            import school
        finally:
            sys.path.remove(HERE)
        dest = os.path.join(self.tmp.name, "lora", "base")

        def fake(repo_id, local_dir, token):
            os.makedirs(local_dir, exist_ok=True)
            with open(os.path.join(local_dir, "model.safetensors"), "w") as f:
                f.write("{}")
            return local_dir

        real = huggingface_hub.snapshot_download
        offline = os.environ.pop("HF_HUB_OFFLINE", None)
        huggingface_hub.snapshot_download = fake
        try:
            with self.assertRaises(RuntimeError):
                school.download_base({"repo": "mlx-community/Qwen2.5-Coder-7B-Instruct-4bit", "dir": dest})
        finally:
            huggingface_hub.snapshot_download = real
            if offline is not None:
                os.environ["HF_HUB_OFFLINE"] = offline
        self.assertEqual(os.listdir(dest), [".part"], "the partial files stay in .part for the next click")


class Serve(unittest.TestCase):
    """The graduates' and the race's server: mlx_lm.server, its model cast as train_dtype casts a
    train's (Dec 3). A faked server and cast: no mlx, no Metal."""

    def school(self):
        sys.path.insert(0, HERE)
        try:
            import school
        finally:
            sys.path.remove(HERE)
        return school

    def test_serve_casts_what_the_server_loads_and_runs_its_main_with_the_argv(self):
        import types

        school = self.school()
        seen = {}
        model = object()

        def load(path, adapter_path=None):
            seen["load"] = (path, adapter_path)
            return (model, "tokenizer", {"config": True})

        def main():
            seen["argv"] = list(sys.argv)
            seen["loaded"] = server.load("/base", adapter_path="/adapter")
            return 0

        server = types.SimpleNamespace(load=load, main=main)
        cast = []
        argv = ["mlx_lm.server", "--model", "/base", "--port", "5"]
        saved = list(sys.argv)
        try:
            self.assertEqual(school.serve(argv, server=server, cast=cast.append), 0)
        finally:
            sys.argv = saved
        self.assertEqual(seen["argv"], argv, "mlx_lm.server parses the engine's flags as its own")
        self.assertEqual(seen["load"], ("/base", "/adapter"))
        self.assertEqual(cast, [model], "the model it loads (with its adapter) is cast once")
        self.assertEqual(seen["loaded"], (model, "tokenizer", {"config": True}), "what load answers is passed on whole")

    def test_the_default_cast_is_train_dtype(self):
        import inspect

        school = self.school()
        self.assertIs(inspect.signature(school.serve).parameters["cast"].default, school.train_dtype)


class FakeMlxLm:
    """mlx_lm.lora and mlx_lm.tuner.trainer as stand-ins, shaped as mlx-lm 0.32.2's: no mlx, no Metal.

    The model is a step counter. train() runs mlx-lm's loop (its own validation read at the top of
    step 1, every steps_per_eval and the last, on the weights of the step before; a report each
    steps_per_report; a save each steps_per_save and at the end); evaluate() records the step of
    the weights it read and the examples it read, and answers `val[step]`.
    """

    def __init__(self, val, n_train=8, n_val=4):
        import argparse
        import types

        self.val = val
        self.native = []
        self.reads = []
        self.stop_in_read = None
        fake = self

        class Model:
            def __init__(self):
                self.step = 0
                self.training = True

            def train(self):
                self.training = True

            def eval(self):
                self.training = False

        self.model = Model()

        def iterate_batches(dataset, batch_size, max_seq_length, loop=False, seed=None, comm_group=None):
            while True:
                for i in range(0, len(dataset) - batch_size + 1, batch_size):
                    yield [dataset[j] for j in range(i, i + batch_size)]
                if not loop:
                    return

        def evaluate(model, dataset, batch_size, num_batches, max_seq_length=2048, loss=None, iterate_batches=iterate_batches, clear_cache_threshold=0, progress_callback=None):
            model.eval()
            seen = []
            for batch in iterate_batches(dataset=dataset, batch_size=batch_size, max_seq_length=max_seq_length, comm_group=None):
                seen.extend(batch)
                if fake.stop_in_read == model.step:
                    school_module().STOPPING = True
            fake.reads.append({"step": model.step, "examples": seen, "training": model.training})
            return fake.val.get(model.step, 9.0)

        def train(model, optimizer, train_dataset, val_dataset=None, args=None, loss=None, iterate_batches=iterate_batches, training_callback=None):
            for it, _batch in zip(range(1, args.iters + 1), iterate_batches(dataset=train_dataset, batch_size=args.batch_size, max_seq_length=args.max_seq_length, loop=True)):
                if val_dataset and (it == 1 or it % args.steps_per_eval == 0 or it == args.iters):
                    fake.native.append(it)
                    if training_callback is not None:
                        training_callback.on_val_loss_report({"iteration": it - 1, "val_loss": 5.0, "val_time": 1.0})
                model.step += 1
                if training_callback is not None and (it % args.steps_per_report == 0 or it == args.iters):
                    training_callback.on_train_loss_report({
                        "iteration": it, "train_loss": 2.0, "learning_rate": 1e-5, "iterations_per_second": 1.0,
                        "tokens_per_second": 400.0 if it % 2 else 600.0, "trained_tokens": 120 * it, "peak_memory": 9.0 + it / 10,
                    })

        def build_parser():
            p = argparse.ArgumentParser()
            for name in ("--model", "--data", "--fine-tune-type", "--adapter-path", "--resume-adapter-file", "--learning-rate"):
                p.add_argument(name, default=None)
            for name in ("--num-layers", "--batch-size", "--iters", "--max-seq-length", "--save-every", "--seed", "--steps-per-eval", "--val-batches", "--steps-per-report"):
                p.add_argument(name, type=int, default=None)
            for name in ("--train", "--mask-prompt", "--grad-checkpoint"):
                p.add_argument(name, action="store_true", default=None)
            return p

        def run(ns):
            targs = types.SimpleNamespace(batch_size=ns.batch_size, iters=ns.iters, val_batches=ns.val_batches, steps_per_report=ns.steps_per_report,
                                          steps_per_eval=ns.steps_per_eval, steps_per_save=ns.save_every, max_seq_length=ns.max_seq_length)
            lora.train(model=fake.model, args=targs, optimizer=None, train_dataset=[f"t{i}" for i in range(n_train)],
                       val_dataset=[f"v{i}" for i in range(n_val)], training_callback=None)

        defaults = {"batch_size": 4, "iters": 1000, "val_batches": 25, "steps_per_report": 10, "steps_per_eval": 200, "save_every": 100, "max_seq_length": 2048}
        trainer = types.ModuleType("mlx_lm.tuner.trainer")
        trainer.iterate_batches, trainer.evaluate, trainer.train = iterate_batches, evaluate, train
        lora = types.ModuleType("mlx_lm.lora")
        lora.build_parser, lora.run, lora.CONFIG_DEFAULTS = build_parser, run, defaults
        lora.train, lora.load = None, None
        tuner = types.ModuleType("mlx_lm.tuner")
        tuner.trainer = trainer
        pkg = types.ModuleType("mlx_lm")
        pkg.lora, pkg.tuner = lora, tuner
        self.modules = {"mlx_lm": pkg, "mlx_lm.lora": lora, "mlx_lm.tuner": tuner, "mlx_lm.tuner.trainer": trainer}

    def __enter__(self):
        self.before = {k: sys.modules.get(k) for k in self.modules}
        sys.modules.update(self.modules)
        return self

    def __exit__(self, *exc):
        for k, v in self.before.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v


def school_module():
    sys.path.insert(0, HERE)
    try:
        import school
    finally:
        sys.path.remove(HERE)
    return school


class LoraValidation(unittest.TestCase):
    """lora_train's validation read at each save and its speed (Dec 3), on a faked mlx-lm: no Metal."""

    def setUp(self):
        self.school = school_module()
        self.school.STOPPING = False
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.school.STOPPING = False
        self.tmp.cleanup()

    def args(self, iters, save=2, every=2, val_batches=-1, batch=1):
        return [
            "--model", "/base", "--train", "--data", "/data", "--fine-tune-type", "lora", "--batch-size", str(batch),
            "--iters", str(iters), "--save-every", str(save), "--steps-per-eval", str(every), "--val-batches", str(val_batches),
            "--steps-per-report", "1", "--adapter-path", self.tmp.name,
        ]

    def run_train(self, fake, args, start=0, of=None):
        import contextlib
        import io

        buf = io.StringIO()
        iters = int(args[args.index("--iters") + 1])
        with fake, contextlib.redirect_stdout(buf):
            reply = self.school.lora_train({"id": 9, "args": args, "start": start, "of": of if of is not None else start + iters})
        return reply, [json.loads(l) for l in buf.getvalue().splitlines() if l.strip()]

    def test_the_validation_loss_is_read_on_the_weights_of_each_save_just_before_its_saved_line(self):
        fake = FakeMlxLm({2: 2.0, 4: 1.5, 6: 1.8, 7: 1.9})
        reply, lines = self.run_train(fake, self.args(7))
        self.assertEqual(reply["step"], 7)
        self.assertEqual(fake.native, [], "mlx-lm reads none of its own: its read scores the step before a save")
        self.assertEqual([r["step"] for r in fake.reads], [2, 4, 6, 7], "each read is of the weights a save wrote")
        self.assertTrue(all(not r["training"] for r in fake.reads))
        self.assertTrue(fake.model.training, "the model trains on after a read")
        marks = [(("val", l["iteration"], l["val_loss"]) if "val_loss" in l else ("saved", l["saved"])) for l in lines if "val_loss" in l or "saved" in l]
        self.assertEqual(marks, [("val", 2, 2.0), ("saved", 2), ("val", 4, 1.5), ("saved", 4), ("val", 6, 1.8), ("saved", 6), ("val", 7, 1.9), ("saved", 7)])
        for i, l in enumerate(lines):
            if "val_loss" in l:
                self.assertEqual(lines[i + 1], {"id": 9, "saved": l["iteration"]}, "the next line is its step's save")
        self.assertEqual([l["step"] for l in lines if "step" in l and "of" in l], [1, 2, 3, 4, 5, 6, 7], "one progress line a step, the last once")

    def test_a_resumed_train_counts_its_reads_from_its_start(self):
        fake = FakeMlxLm({2: 1.2, 4: 1.1})
        _reply, lines = self.run_train(fake, self.args(4), start=230, of=600)
        self.assertEqual([(l["iteration"], l["val_loss"]) for l in lines if "val_loss" in l], [(232, 1.2), (234, 1.1)])
        self.assertEqual([l["saved"] for l in lines if "saved" in l], [232, 234])

    def test_val_batches_caps_the_read_at_the_same_evenly_spaced_examples_every_time(self):
        fake = FakeMlxLm({}, n_val=9)
        self.run_train(fake, self.args(4, val_batches=3))
        self.assertEqual([r["examples"] for r in fake.reads], [["v0", "v3", "v6"]] * 2)
        whole = FakeMlxLm({}, n_val=9)
        self.run_train(whole, self.args(2, val_batches=-1))
        self.assertEqual(whole.reads[0]["examples"], [f"v{i}" for i in range(9)], "-1 reads the whole set")

    def test_a_stop_during_a_read_drops_it_and_the_checkpoint_is_still_saved(self):
        fake = FakeMlxLm({2: 2.0, 4: 1.5})
        fake.stop_in_read = 4
        reply, lines = self.run_train(fake, self.args(10))
        self.assertTrue(reply["stopped"])
        self.assertEqual([l["iteration"] for l in lines if "val_loss" in l], [2], "the read cut short says nothing")
        self.assertEqual([l["saved"] for l in lines if "saved" in l], [2, 4])
        self.assertEqual(reply["step"], 4)

    def test_a_validation_loss_that_is_not_finite_stops_the_train_as_diverged(self):
        fake = FakeMlxLm({2: 2.0, 4: float("nan")})
        reply, lines = self.run_train(fake, self.args(10))
        self.assertEqual(reply["diverged"], {"iteration": 4, "loss": "nan"})
        self.assertEqual(reply["step"], 4, "no step is trained after it")
        self.assertFalse(any(isinstance(v, float) and not math.isfinite(v) for l in lines for v in l.values()))

    def test_each_loss_line_carries_the_trains_tokens_per_second_and_peak_memory(self):
        fake = FakeMlxLm({})
        _reply, lines = self.run_train(fake, self.args(3))
        losses = [l for l in lines if "loss" in l]
        # 120 tokens a step at 400, 600 and 400 tokens a second: 360 tokens over 0.3 + 0.2 + 0.3 seconds
        self.assertEqual([l["trained_tokens"] for l in losses], [120, 240, 360])
        self.assertEqual(losses[-1]["tokens_per_second"], 450.0)
        self.assertEqual(losses[-1]["peak_memory"], 9.3)


class CountTokens(unittest.TestCase):
    """Each example counted in the base's own chat template (Dec 7), with a fake tokenizer: nothing is loaded."""

    class Tok:
        def __init__(self):
            self.calls = []

        def apply_chat_template(self, messages, tools=None, return_dict=True):
            self.calls.append((tools, return_dict))
            # one token per character of content, plus two per message for the template's markers
            return [0] * sum(len(m["content"]) + 2 for m in messages)

    def setUp(self):
        self.school = school_module()
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name, lines):
        path = os.path.join(self.tmp.name, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write("".join(l + "\n" for l in lines))
        return path

    def test_counts_each_line_in_order_and_skips_blank_lines(self):
        chat = lambda s: json.dumps({"messages": [{"role": "user", "content": s}, {"role": "assistant", "content": "ok"}]})
        train = self.write("train.jsonl", [chat("abc"), "", chat("a" * 10), "not json", json.dumps({"x": 1})])
        valid = self.write("valid.jsonl", [chat("")])
        tok = self.Tok()
        got = self.school.count_tokens({"model": self.tmp.name, "files": [train, valid]}, load=lambda m: tok)
        self.assertEqual(got, {"counts": [[9, 16, None, None], [6]]})
        self.assertTrue(all(rd is False for _, rd in tok.calls), "token ids, never a dict")

    def test_tools_reach_the_template(self):
        line = json.dumps({"messages": [{"role": "user", "content": "x"}], "tools": [{"name": "t"}]})
        path = self.write("t.jsonl", [line])
        tok = self.Tok()
        self.school.count_tokens({"model": self.tmp.name, "files": [path]}, load=lambda m: tok)
        self.assertEqual(tok.calls[0][0], [{"name": "t"}])

    def test_refuses_relative_paths_and_odd_requests(self):
        for bad in ({"model": "rel", "files": ["/x"]}, {"model": "/m", "files": []}, {"model": "/m", "files": ["rel"]}, {"model": "/m", "files": ["/a"] * 5}):
            with self.assertRaises(ValueError):
                self.school.count_tokens(bad, load=lambda m: self.Tok())

    def test_is_a_command(self):
        self.assertIs(self.school.COMMANDS["count_tokens"], self.school.count_tokens)


class LoraParameters(unittest.TestCase):
    """A bred child's rank, scale and dropout reach mlx-lm (Stage 5); nothing else does."""

    def setUp(self):
        self.school = school_module()
        self.school.STOPPING = False
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def captured(self, params):
        import contextlib
        import io

        fake = FakeMlxLm({})
        seen = {}
        real = fake.modules["mlx_lm.lora"].run

        def run(ns):
            seen["lora_parameters"] = getattr(ns, "lora_parameters", None)
            return real(ns)

        fake.modules["mlx_lm.lora"].run = run
        args = ["--model", "/base", "--train", "--data", "/data", "--fine-tune-type", "lora", "--batch-size", "1", "--iters", "2",
                "--save-every", "2", "--steps-per-eval", "2", "--val-batches", "-1", "--steps-per-report", "1", "--adapter-path", self.tmp.name]
        with fake, contextlib.redirect_stdout(io.StringIO()):
            self.school.lora_train({"id": 9, "args": args, "start": 0, "of": 2, **({} if params is None else {"lora_parameters": params})})
        return seen

    def test_a_childs_rank_reaches_mlx_lm_and_none_keeps_the_defaults(self):
        self.assertEqual(self.captured({"rank": 16, "scale": 20, "dropout": 0})["lora_parameters"], {"rank": 16, "scale": 20.0, "dropout": 0.0})
        self.assertIsNone(self.captured(None)["lora_parameters"], "the fake's defaults hold none, so nothing was set")

    def test_lora_parameters_out_of_bounds_or_with_other_keys_are_refused(self):
        for bad in ({"rank": 0}, {"rank": 512}, {"rank": 8.5}, {"scale": -1}, {"dropout": 0.9}, {"rank": 8, "keys": ["x"]}, "rank 8"):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.school.lora_parameters(bad)


def breed_module():
    sys.path.insert(0, HERE)
    try:
        import breed
    finally:
        sys.path.remove(HERE)
    return breed


class MergeAdapters(unittest.TestCase):
    """merge_adapters (Stage 5): crossing tiny synthetic adapters of one base, checked against the dense math."""

    MODULES = {"model.layers.0.self_attn.q_proj": (12, 10), "model.layers.0.mlp.down_proj": (20, 12), "model.layers.1.self_attn.q_proj": (12, 10)}

    def setUp(self):
        import numpy as np

        self.np = np
        self.breed = breed_module()
        self.tmp = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp.cleanup()

    def adapter(self, name, rank, seed, scale=20.0, model="/base", modules=None, num_layers=2, kind="lora"):
        rng = self.np.random.default_rng(seed)
        d = os.path.join(self.tmp.name, name)
        os.makedirs(d)
        tensors = {}
        for m, (i, o) in (modules or self.MODULES).items():
            tensors[m + ".lora_a"] = rng.standard_normal((i, rank)).astype(self.np.float32) * 0.1
            tensors[m + ".lora_b"] = rng.standard_normal((rank, o)).astype(self.np.float32) * 0.1
        self.breed.write_safetensors(os.path.join(d, "adapters.safetensors"), tensors)
        with open(os.path.join(d, "adapter_config.json"), "w") as f:
            json.dump({"model": model, "fine_tune_type": kind, "num_layers": num_layers, "lora_parameters": {"rank": rank, "scale": scale, "dropout": 0.0}}, f)
        return d, tensors

    def dense(self, tensors, m, scale):
        return scale * (tensors[m + ".lora_a"].astype(self.np.float64) @ tensors[m + ".lora_b"].astype(self.np.float64))

    def merged(self, out):
        t = self.breed.read_safetensors(os.path.join(out, "adapters.safetensors"))
        with open(os.path.join(out, "adapter_config.json")) as f:
            return t, json.load(f)

    def test_the_safetensors_round_trip_is_exact_and_bf16_is_widened(self):
        d, tensors = self.adapter("p", 4, 1)
        back = self.breed.read_safetensors(os.path.join(d, "adapters.safetensors"))
        for k, v in tensors.items():
            self.assertTrue(self.np.array_equal(back[k], v))
        x = self.np.array([1.5, -2.0, 0.15625], dtype=self.np.float32)
        raw = (x.view(self.np.uint32) >> 16).astype(self.np.uint16).tobytes()
        head = json.dumps({"w": {"dtype": "BF16", "shape": [3], "data_offsets": [0, 6]}}).encode()
        p = os.path.join(self.tmp.name, "bf16.safetensors")
        with open(p, "wb") as f:
            f.write(len(head).to_bytes(8, "little") + head + raw)
        self.assertTrue(self.np.array_equal(self.breed.read_safetensors(p)["w"], x))

    def test_linear_is_exactly_the_weighted_sum_at_the_summed_rank_with_scales_folded(self):
        a, ta = self.adapter("a", 4, 1, scale=20.0)
        b, tb = self.adapter("b", 8, 2, scale=10.0)
        out = os.path.join(self.tmp.name, "child")
        r = self.breed.merge({"method": "linear", "parents": [{"dir": a, "weight": 0.7}, {"dir": b, "weight": 0.3}], "out": out})
        self.assertEqual(r["rank"], 12)
        t, cfg = self.merged(out)
        self.assertEqual(cfg["lora_parameters"]["rank"], 12)
        self.assertEqual(cfg["lora_parameters"]["scale"], 20.0)
        self.assertEqual(cfg["merged"]["method"], "linear")
        for m in self.MODULES:
            want = 0.7 * self.dense(ta, m, 20.0) + 0.3 * self.dense(tb, m, 10.0)
            self.assertTrue(self.np.allclose(self.dense(t, m, 20.0), want, atol=1e-5), m)
        self.assertEqual(len(r["sha256"]), 64)

    def test_dare_at_density_1_is_the_weighted_sum_refactored_to_rank_r_exactly(self):
        a, ta = self.adapter("a", 2, 1)
        b, tb = self.adapter("b", 2, 2)
        out = os.path.join(self.tmp.name, "child")
        r = self.breed.merge({"method": "dare", "density": 1.0, "rank": 4, "parents": [{"dir": a, "weight": 0.5}, {"dir": b, "weight": 0.5}], "out": out})
        self.assertEqual(r["rank"], 4)
        t, cfg = self.merged(out)
        self.assertEqual(cfg["lora_parameters"]["rank"], 4)
        for m, (i, o) in self.MODULES.items():
            self.assertEqual(t[m + ".lora_a"].shape, (i, 4))
            self.assertEqual(t[m + ".lora_b"].shape, (4, o))
            want = 0.5 * self.dense(ta, m, 20.0) + 0.5 * self.dense(tb, m, 20.0)
            self.assertTrue(self.np.allclose(self.dense(t, m, 20.0), want, atol=1e-4), m)

    def test_dare_drops_about_its_share_and_rescales_the_rest_reproducibly(self):
        np = self.np
        u = np.ones((200, 50), dtype=np.float32)
        out = self.breed.dare([u], [1.0], 0.3, np.random.default_rng(0))
        kept = out != 0
        self.assertAlmostEqual(kept.mean(), 0.3, delta=0.03)
        self.assertTrue(np.allclose(out[kept], 1 / 0.3))
        self.assertTrue(np.array_equal(out, self.breed.dare([u], [1.0], 0.3, np.random.default_rng(0))))

    def test_ties_trims_elects_a_sign_and_averages_only_the_agreeing_entries(self):
        np = self.np
        u1 = np.array([[3.0, -1.0, 0.1, 2.0]], dtype=np.float32)
        u2 = np.array([[1.0, 2.0, -0.2, -4.0]], dtype=np.float32)
        got = self.breed.ties([u1, u2], [1.0, 1.0], 0.75)
        # trimmed to the top 3 of 4: u1 [3, -1, 0, 2], u2 [1, 2, 0, -4]; elected signs + + 0 -; agreeing means 2, 2, 0, -4
        self.assertTrue(np.allclose(got, [[2.0, 2.0, 0.0, -4.0]]))

    def test_ties_on_identical_parents_gives_the_parent_back_at_its_rank(self):
        import shutil

        a, ta = self.adapter("a", 3, 1)
        b = os.path.join(self.tmp.name, "b")
        shutil.copytree(a, b)
        out = os.path.join(self.tmp.name, "child")
        self.breed.merge({"method": "ties", "density": 1.0, "parents": [{"dir": a, "weight": 0.5}, {"dir": b, "weight": 0.5}], "out": out})
        t, cfg = self.merged(out)
        self.assertEqual(cfg["lora_parameters"]["rank"], 3, "the parents' rank when none is asked")
        for m in self.MODULES:
            self.assertTrue(self.np.allclose(self.dense(t, m, 20.0), self.dense(ta, m, 20.0), atol=1e-4), m)

    def test_low_rank_is_the_best_rank_r_approximation(self):
        np = self.np
        m = np.random.default_rng(3).standard_normal((30, 40)).astype(np.float32)
        a, b = self.breed.low_rank(m, 5)
        u, s, vt = np.linalg.svd(m.astype(np.float64), full_matrices=False)
        best = (u[:, :5] * s[:5]) @ vt[:5]
        self.assertLess(np.linalg.norm(a @ b - best) / np.linalg.norm(best), 1e-3)

    def test_parents_that_do_not_line_up_are_never_crossed(self):
        a, _ = self.adapter("a", 4, 1)
        other_base, _ = self.adapter("b", 4, 2, model="/other")
        other_mods, _ = self.adapter("c", 4, 3, modules={"model.layers.0.self_attn.q_proj": (12, 10)})
        other_size, _ = self.adapter("d", 4, 4, modules={**self.MODULES, "model.layers.0.mlp.down_proj": (24, 12)})
        dora, _ = self.adapter("e", 4, 5, kind="dora")
        layers, _ = self.adapter("f", 4, 6, num_layers=8)
        out = os.path.join(self.tmp.name, "child")
        for bad in (other_base, other_mods, other_size, dora, layers):
            with self.assertRaises(ValueError, msg=bad):
                self.breed.merge({"method": "linear", "parents": [{"dir": a, "weight": 0.5}, {"dir": bad, "weight": 0.5}], "out": out})
        two = [{"dir": a, "weight": 0.5}, {"dir": a, "weight": 0.5}]
        for req in ({"method": "slerp", "parents": two}, {"method": "linear", "parents": [{"dir": a, "weight": 1}]}, {"method": "ties", "density": 0, "parents": two},
                    {"method": "linear", "parents": [{"dir": "rel", "weight": 1}, {"dir": a, "weight": 1}]}, {"method": "linear", "parents": [{"dir": a, "weight": -1}, {"dir": a, "weight": 1}]}):
            with self.assertRaises(ValueError, msg=str(req)):
                self.breed.merge({"out": out, **req})
        self.assertFalse(os.path.exists(os.path.join(out, "adapters.safetensors")), "nothing is written for a refused cross")

    def test_merge_adapters_runs_through_the_line_loop_with_a_step_per_module(self):
        a, _ = self.adapter("a", 2, 1)
        b, _ = self.adapter("b", 2, 2)
        out = os.path.join(self.tmp.name, "child")
        req = {"id": 4, "cmd": "merge_adapters", "method": "dare", "density": 0.5, "seed": 7, "parents": [{"dir": a, "weight": 0.5}, {"dir": b, "weight": 0.5}], "out": out}
        res = subprocess.run([sys.executable, SCHOOL], input=json.dumps(req) + "\n", capture_output=True, text=True, cwd=self.tmp.name, env=env(), timeout=120)
        self.assertEqual(res.returncode, 0, res.stderr)
        lines = [json.loads(l) for l in res.stdout.splitlines() if l.strip()]
        self.assertEqual([l["step"] for l in lines if "step" in l], [1, 2, 3])
        last = lines[-1]
        self.assertTrue(last["ok"], last)
        self.assertEqual((last["method"], last["modules"], last["stopped"]), ("dare", 3, False))
        self.assertTrue(os.path.exists(os.path.join(out, "adapters.safetensors")))
