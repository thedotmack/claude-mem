import json, sqlite3, subprocess, tempfile, unittest
from unittest.mock import patch
from pathlib import Path
from knowledge import document, suggest, note, timeline, absorb
from explorer import snapshot
from indexer import db, scan
from main import forget
from workspace import context


class Knowledge(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        self.path = self.base / "sample"
        subprocess.run(["git", "init", "-q", str(self.path)], check=True)
        self.root = str(self.path)
        self.c = db(self.base / "data")
        self.addCleanup(self.c.close)
        self.src = self.path / "jobs.ts"
        self.src.write_text("export function storeJob(){}")
        (self.path / "main.ts").write_text('import {storeJob} from "./jobs";storeJob()')
        (self.path / "package.json").write_text(
            json.dumps({"description": "Test </script><script>window.bad=1</script>"})
        )
        scan(self.c, self.path)

    def test_updates_and_deletions(self):
        before = document(self.c, self.root)
        self.assertEqual(before["examples"]["jobs.ts"], ["main.ts"])
        self.assertEqual(before["entries"], ["main.ts"])
        self.src.unlink()
        scan(self.c, self.path)
        after = document(self.c, self.root)
        self.assertEqual(after["edges"], 0)
        self.assertEqual(after["files"], before["files"] - 1)

    def test_revision_history_and_suppression(self):
        first = note(
            self.c, self.root, "jobs.ts", "Keep scheduled imports on the local queue"
        )
        second = note(
            self.c, self.root, "jobs.ts", "Move batch delivery into a separate worker"
        )
        latest, old = timeline(self.c, self.root)
        self.assertEqual((latest["previous"], old["status"]), (first, "superseded"))
        self.assertEqual(latest["id"], second)
        self.assertEqual(suggest(self.c, self.root, "scheduled imports"), [])
        self.assertEqual(suggest(self.c, self.root, "batch delivery"), ["jobs.ts"])
        cfg = dict(folders=[self.root], recall=True, learn=True)
        req = dict(cwd=self.root, prompt="batch delivery")
        text = context(self.c, cfg, req)
        self.assertIn("jobs.ts", text)
        self.assertNotIn("separate worker", text)
        self.src.write_text("export function replaceJob(){}")
        self.assertNotIn("jobs.ts", context(self.c, cfg, req))
        scan(self.c, self.path)
        self.assertEqual(timeline(self.c, self.root)[0]["status"], "changed")
        self.assertFalse(suggest(self.c, self.root, "batch delivery"))
        self.src.unlink()
        scan(self.c, self.path)
        self.assertEqual(timeline(self.c, self.root)[0]["status"], "removed")
        forget(self.c, self.root)
        for table in ("architecture", "decisions", "experience"):
            self.assertEqual(
                self.c.execute("select count(*) from " + table).fetchone()[0], 0
            )

    def test_local_memory_and_scope(self):
        m = sqlite3.connect(":memory:")
        self.addCleanup(m.close)
        m.executescript("""create table observations(id,memory_session_id,prompt_number,files_modified,created_at_epoch);
          create table sdk_sessions(content_session_id,memory_session_id,cwd);
          create table user_prompts(content_session_id,prompt_number,prompt_text,created_at_epoch);""")
        m.execute("insert into sdk_sessions values(1,2,?)", (self.root,))
        for i, q in enumerate(
            ["weekly newsletter delivery", "<private>never retain this</private>"]
        ):
            m.execute("insert into user_prompts values(1,?,?,1)", (i, q))
            m.execute(
                "insert into observations values(?,2,?,?,2)", (i, i, '["jobs.ts"]')
            )
        for _ in range(2):
            absorb(self.c, m, {self.root})
        self.assertEqual(suggest(self.c, self.root, "weekly newsletter"), ["jobs.ts"])
        self.assertEqual(suggest(self.c, self.root, "never retain"), [])
        self.assertEqual(suggest(self.c, "other", "weekly newsletter"), [])
        self.assertEqual(document(self.c, self.root)["learned"], 1)
        self.assertFalse(
            suggest(self.c, self.root, "weekly newsletter", include_memory=False)
        )
        self.src.write_text("export function unrelated(){}")
        scan(self.c, self.path)
        absorb(self.c, m, {self.root})
        self.assertFalse(suggest(self.c, self.root, "weekly newsletter"))
        m.execute("delete from observations")
        absorb(self.c, m, {self.root})
        self.assertEqual(suggest(self.c, self.root, "weekly newsletter"), [])

    def test_export_is_inert_and_scoped(self):
        with patch("explorer.HOME", self.base):
            file = snapshot(self.c, {self.root})
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            self.assertNotIn("</script><script>window.bad", file.read_text())
            with self.assertRaises(ValueError):
                snapshot(self.c, set())

    def test_invalid_note(self):
        for path, msg in [
            ("missing.ts", "something here"),
            ("jobs.ts", "<private>example"),
        ]:
            with self.assertRaises(ValueError):
                note(self.c, self.root, path, msg)

    def test_citations_require_same_turn_read_and_successful_result(self):
        from citations import reconcile
        import re

        folder = self.base / "logs" / re.sub("[^a-zA-Z0-9]", "-", self.root)
        folder.mkdir(parents=True)

        def event(kind, content):
            return dict(cwd=self.root, type=kind, message=dict(content=content))

        prompt = event("user", "Explain recurring overnight scheduling")
        read = event(
            "assistant",
            [
                dict(
                    type="tool_use",
                    name="Read",
                    id="read",
                    input={"file_path": str(self.src)},
                )
            ],
        )
        result = event("user", [dict(type="tool_result", tool_use_id="read")])
        answer = event("assistant", [dict(type="text", text="See jobs.ts")])

        def found(rows):
            (folder / "session.jsonl").write_text("\n".join(map(json.dumps, rows)))
            reconcile(self.c, {self.root}, folder.parent)
            return suggest(self.c, self.root, "overnight scheduling")

        self.assertFalse(found([prompt, read, answer]))
        self.assertFalse(
            found([prompt, read, result, event("user", "next topic"), answer])
        )
        self.assertFalse(
            found(
                [event("user", "<private>overnight scheduling"), read, result, answer]
            )
        )
        self.assertEqual(found([prompt, read, result, answer]), ["jobs.ts"])
        self.assertFalse(
            suggest(self.c, self.root, "overnight scheduling", include_citations=False)
        )
        first = [prompt, read, result, answer]
        second = [event("user", "Explain invoice reconciliation"), read, result, answer]
        self.assertTrue(found(first + second))
        self.assertEqual(
            suggest(self.c, self.root, "invoice reconciliation"), ["jobs.ts"]
        )
        self.assertFalse(suggest(self.c, self.root, "overnight invoice"))
        self.assertEqual(document(self.c, self.root)["learned"], 1)
        self.src.write_text("export function nextJob(){}")
        scan(self.c, self.path)
        third = [
            event("user", "Investigate broken notifications"),
            read,
            result,
            answer,
        ]
        self.assertFalse(found(first + second + third))
        self.assertFalse(suggest(self.c, self.root, "invoice reconciliation"))
        self.assertEqual(
            suggest(self.c, self.root, "broken notifications"), ["jobs.ts"]
        )
        self.assertFalse(found(first + second))
        self.assertFalse(suggest(self.c, self.root, "broken notifications"))
        self.assertFalse(found([prompt, read, result]))
