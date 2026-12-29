const test = require("node:test");
const assert = require("node:assert/strict");
const { load, storage, TFile } = require("./support.cjs");
const { parseNoteRecord, VaultProfile } = load(["normalizer", "vaultProfile"]);

test("a status that says the review is done outranks a file name written before it", () => {
  const profile = new VaultProfile({ ...storage(), vault: { getName: () => "Personal", getRoot: () => ({ children: [] }), getAbstractFileByPath: () => null } });
  const pending = (name, review_status) => parseNoteRecord(new TFile(`Active Deals/北辰/${name}.md`), { frontmatter: { review_status } }, profile).needsReview;
  for (const status of ["source_reviewed", "reviewed", "independently_reviewed", "source-summary-reviewed", "独立全文复核通过", "独立校对通过，保留要点原文", "正式纪要已校对；保留口径边界",
    "表格复核通过；图中未能辨认的字段保留说明", "全文归档，正文核验通过",
    "已复核 2026-12-20", "已复核（李工）", "复核通过（2026-12-20）", "已校对、已归档", "已校对并归档", "已复核！", "已复核 ✅", "已复核：无误", "已复核全文", "已复审一遍", "校对通过 v2", "已复核，待投委会审议", "已复核；待审批付款"]) {
    assert.equal(pending("访谈（日期待确认）", status), false, status);
  }
  for (const status of [undefined, "", "复用既有整理稿", "unreviewed", "not_reviewed", "to_be_reviewed", "human_not_reviewed", "partially_reviewed", "to be reviewed", "not-reviewed",
    "独立复审通过；访谈日期待确认", "已校对；数字待核", "独立校对通过；数字待逐项复核", "复核通过后再发", "未复核通过", "尚未复核通过", "部分已校对", "已校对一半", "已复核（部分）", "已复核（仅财务数字）", "已复核 第一章", "已复核第一章", "已复核大纲", "已校对 3 页", "已校对 40%", "已校对前半", "已复核完成后再发", "校对通过之后发出",
    "已校对，待李工审核", "已复核，待确认"]) {
    assert.equal(pending("访谈（日期待确认）", status), true, String(status));
  }
  assert.equal(pending("访谈", "待逐项复核"), true);
  assert.equal(pending("访谈", "source_reviewed"), false);
});
