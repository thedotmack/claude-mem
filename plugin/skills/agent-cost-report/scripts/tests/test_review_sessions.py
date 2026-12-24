import test_rollup as tr
from acr import labels


class ReviewSessions(tr.Fixture):
    def test_stale_review_cannot_relabel_a_different_session(self):
        report, _, review = self.build()
        items = report["line_items"]
        entry = dict(review["items"][0], category="Feature", reviewed_by="Alex")
        self.assertNotEqual(entry["session_ids"], items[1]["session_ids"])
        entry["work_item_id"] = items[1]["work_item_id"]
        with self.assertRaisesRegex(labels.ReviewError, entry["work_item_id"]):
            labels.apply_review(items, [entry], "now")
        self.assertEqual(items[1]["label_source"], "keyword")

    def test_matching_and_legacy_reviews_still_apply(self):
        report, _, review = self.build()
        first, second = [dict(entry, category="Feature", reviewed_by="Alex") for entry in review["items"][:2]]
        del second["session_ids"]
        self.assertEqual(labels.apply_review(report["line_items"], [first, second], "now"), 2)
