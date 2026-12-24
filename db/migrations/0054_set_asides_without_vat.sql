-- Money set aside from income is stored when the income is saved. Where that income
-- has VAT recorded, it was worked out from the full payment. This adds the entries
-- that bring it down to the amount without VAT, and to nothing for HMRC payments.
--
-- Only income that has something set aside and VAT above zero is touched, so a
-- workspace without VAT gets no entries. Existing entries and gifts stay as they are.
-- A plan on gross income keeps its figure, except for HMRC payments. The rounding
-- matches calculateAllocations in packages/core/src/stewardship.ts.

WITH "set_aside" AS (
  SELECT
    "workspace_id", "source_transaction_id", "plan_version_id", "bucket_id", "currency", "effective_date",
    sum("amount_minor")::bigint AS "amount_minor"
  FROM "income_allocations"
  WHERE "entry_type" <> 'fulfillment'
  GROUP BY 1, 2, 3, 4, 5, 6
  HAVING sum("amount_minor") <> 0
),
"income" AS (
  SELECT DISTINCT
    s."workspace_id", s."source_transaction_id", s."plan_version_id", s."currency", s."effective_date",
    ((t."amount" - t."vat_amount") * 100)::bigint AS "income_minor",
    p."rounding_bucket_key"
  FROM "set_aside" s
  INNER JOIN "transactions" t ON t."id" = s."source_transaction_id" AND t."workspace_id" = s."workspace_id"
  INNER JOIN "allocation_plan_versions" p ON p."id" = s."plan_version_id"
  WHERE t."type" = 'income'
    AND t."vat_amount" > 0
    AND (p."income_basis" = 'net' OR t."vat_settlement")
),
"portions" AS (
  SELECT
    i.*,
    b."id" AS "bucket_id",
    b."basis_points",
    i."income_minor" * b."basis_points" / 10000 AS "portion",
    i."income_minor" * (10000 - sum(b."basis_points") OVER "plan")::bigint / 10000 AS "unallocated",
    row_number() OVER (
      PARTITION BY i."source_transaction_id", i."plan_version_id"
      ORDER BY (b."key" = i."rounding_bucket_key") DESC NULLS LAST, b."sort_order" DESC
    ) = 1 AS "takes_remainder"
  FROM "income" i
  INNER JOIN "allocation_buckets" b ON b."plan_version_id" = i."plan_version_id"
  WINDOW "plan" AS (PARTITION BY i."source_transaction_id", i."plan_version_id")
),
"targets" AS (
  SELECT
    p.*,
    p."portion" + CASE WHEN p."takes_remainder"
      THEN p."income_minor" - p."unallocated"
        - (sum(p."portion") OVER (PARTITION BY p."source_transaction_id", p."plan_version_id"))::bigint
      ELSE 0
    END AS "target_minor"
  FROM "portions" p
)
INSERT INTO "income_allocations" (
  "id", "workspace_id", "source_transaction_id", "plan_version_id", "bucket_id", "entry_type",
  "amount_minor", "currency", "basis_points_applied", "note", "effective_date"
)
SELECT
  gen_random_uuid()::text, t."workspace_id", t."source_transaction_id", t."plan_version_id", t."bucket_id", 'adjustment',
  t."target_minor" - coalesce(s."amount_minor", 0), t."currency", t."basis_points", 'VAT taken out', t."effective_date"
FROM "targets" t
LEFT JOIN "set_aside" s USING (
  "workspace_id", "source_transaction_id", "plan_version_id", "bucket_id", "currency", "effective_date"
)
WHERE t."target_minor" <> coalesce(s."amount_minor", 0);
