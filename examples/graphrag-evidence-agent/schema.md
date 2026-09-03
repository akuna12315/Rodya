# 证据图 Schema

`nodes[]` 包含 `id`、`type`、`name`、`properties`、`evidence[]`。`edges[]` 包含稳定 `id`、`subject`、`relation`、`object`、`valid_from`、`valid_to`、`properties`、`confidence`、`extraction_method` 和 `evidence`。

证据定位规范：Markdown 使用 `line=N`，CSV 使用主键如 `usage_id=U001`，JSONL 使用记录主键如 `notice_id=N001`。边 ID 由“主语、关系、宾语、来源文件、来源定位”的 SHA-256 摘要生成，因此重复导入不会产生重复边，不同来源也不会互相覆盖。

主要实体类型包括 client、department、project、billing_account、product、product_name、policy、price_rule、contract、usage、notice、ticket。关系词不限定业务，但内置解析器使用 `BELONGS_TO`、`OWNED_BY`、`BILLED_TO`、`USES_PRODUCT`、`SETS_PRICE`、`DISCOUNTS_PRODUCT`、`GRANTS_FREE_ALLOWANCE` 等清晰动词。
