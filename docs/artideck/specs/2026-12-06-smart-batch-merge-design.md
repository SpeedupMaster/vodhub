# VodHub 影片智能互补融合、批量合并与采集自动合并设计方案

引入字段级智能互补与择优融合引擎（`video-merge-plan.ts`），升级后台「影片 → 待确认合并」支持多选安全批量合并与 4 列智能融合预览，并放宽采集时的跨分类严格同名同年份自动合并规则与占位词清洗补全。

- Design: `.artideck/artifacts/document/smart-batch-merge/doc.xml`
- Read: `adeck get --artifact document/smart-batch-merge --detail --project-dir .` (through the adeck:artifacts launcher)
- Approved: 2026-12-06
