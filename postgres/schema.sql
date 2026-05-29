-- Amazon EU Dashboard — Postgres schema
-- Виконати один раз перед першим запуском n8n workflow.
-- Безпечно повторювати (IF NOT EXISTS).

-- ============================================================
-- 1. FACTS: SKU-рівень, по місяцях і ринках
-- ============================================================
CREATE TABLE IF NOT EXISTS facts (
  month             TEXT     NOT NULL,   -- '2026-04'
  marketplace       TEXT     NOT NULL,   -- 'Amazon.de'
  asin              TEXT     NOT NULL,
  primary_sku       TEXT,
  name              TEXT,
  units             INT,
  sales             NUMERIC(12,2),
  refunds           INT,
  refund_pct        NUMERIC(6,2),
  ads               NUMERIC(12,2),
  ppc               NUMERIC(12,2),
  amazon_fees       NUMERIC(12,2),
  cog               NUMERIC(12,2),
  vat               NUMERIC(12,2),
  gross_profit      NUMERIC(12,2),
  net_profit        NUMERIC(12,2),
  margin            NUMERIC(6,2),
  roi               NUMERIC(8,2),
  bsr               INT,
  sessions          INT,
  acos              NUMERIC(8,2),
  avg_sale_price    NUMERIC(10,2),
  PRIMARY KEY (month, marketplace, asin)
);

CREATE INDEX IF NOT EXISTS idx_facts_marketplace ON facts(marketplace);
CREATE INDEX IF NOT EXISTS idx_facts_asin        ON facts(asin);

-- ============================================================
-- 2. MARKETPLACE_TOTALS: агреговані тотали по ринку (з CSV рядків Amazon.xx)
-- ============================================================
CREATE TABLE IF NOT EXISTS marketplace_totals (
  month         TEXT NOT NULL,
  marketplace   TEXT NOT NULL,
  units         INT,
  sales         NUMERIC(12,2),
  refunds       INT,
  refund_pct    NUMERIC(6,2),
  ads           NUMERIC(12,2),
  amazon_fees   NUMERIC(12,2),
  cog           NUMERIC(12,2),
  gross_profit  NUMERIC(12,2),
  net_profit    NUMERIC(12,2),
  margin        NUMERIC(6,2),
  roi           NUMERIC(8,2),
  sessions      INT,
  acos          NUMERIC(8,2),
  PRIMARY KEY (month, marketplace)
);

-- ============================================================
-- 3. INSIGHTS: AI watchlist
-- ============================================================
CREATE TABLE IF NOT EXISTS insights (
  month             TEXT NOT NULL,
  marketplace       TEXT NOT NULL,
  asin              TEXT NOT NULL,
  primary_sku       TEXT,
  name              TEXT,
  trigger_tags      TEXT[],                 -- ['margin_drop', 'refunds_spike']
  severity          NUMERIC,                -- сума зважених flags
  delta_summary     JSONB,                  -- {sales:{prev,curr,delta_pct}, margin:{...}, ...}
  explanation       TEXT,                   -- LLM укр., 1-2 речення
  suggested_action  TEXT,                   -- LLM укр., що подивитись далі
  created_at        TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (month, marketplace, asin)
);

CREATE INDEX IF NOT EXISTS idx_insights_severity ON insights(month, severity DESC);

-- ============================================================
-- VIEWS — спрощують Metabase queries (KPI cards, country breakdown)
-- ============================================================

-- Портфель: тотали по місяцях
CREATE OR REPLACE VIEW v_portfolio_mom AS
SELECT
  month,
  SUM(sales)        AS sales,
  SUM(units)        AS units,
  SUM(net_profit)   AS net_profit,
  CASE WHEN SUM(sales) > 0
       THEN ROUND(SUM(net_profit) / SUM(sales) * 100, 2)
       ELSE NULL END AS margin_pct,
  CASE WHEN SUM(cog) + SUM(ads) + SUM(amazon_fees) > 0
       THEN ROUND(SUM(net_profit) / (SUM(cog) + SUM(ads) + SUM(amazon_fees)) * 100, 2)
       ELSE NULL END AS roi_pct
FROM facts
GROUP BY month;

-- Розріз по країнах — для блоку 2 (тотали + дельти MoM)
CREATE OR REPLACE VIEW v_country_breakdown AS
WITH t AS (
  SELECT month, marketplace, units, sales, net_profit, margin, roi
  FROM marketplace_totals
)
SELECT
  curr.marketplace,
  curr.month                                   AS month,
  curr.sales                                   AS sales,
  curr.net_profit                              AS net_profit,
  curr.margin                                  AS margin_pct,
  curr.units                                   AS units,
  prev.sales                                   AS sales_prev,
  prev.net_profit                              AS net_profit_prev,
  CASE WHEN prev.sales > 0
       THEN ROUND((curr.sales - prev.sales) / prev.sales * 100, 1)
       ELSE NULL END                           AS sales_delta_pct,
  CASE WHEN prev.net_profit <> 0
       THEN ROUND((curr.net_profit - prev.net_profit) / ABS(prev.net_profit) * 100, 1)
       ELSE NULL END                           AS profit_delta_pct,
  curr.margin - prev.margin                    AS margin_delta_pp
FROM t curr
LEFT JOIN t prev
  ON prev.marketplace = curr.marketplace
 AND prev.month       = TO_CHAR((TO_DATE(curr.month,'YYYY-MM') - INTERVAL '1 month'), 'YYYY-MM');

-- SKU-рівень з дельтами MoM (для drill-down)
CREATE OR REPLACE VIEW v_sku_mom AS
WITH s AS (
  SELECT month, marketplace, asin, primary_sku, name,
         units, sales, net_profit, margin, refund_pct, acos, bsr
  FROM facts
)
SELECT
  curr.marketplace, curr.asin, curr.primary_sku, curr.name,
  curr.month, curr.units, curr.sales, curr.net_profit, curr.margin,
  prev.sales       AS sales_prev,
  prev.net_profit  AS net_profit_prev,
  prev.margin      AS margin_prev,
  CASE WHEN prev.sales > 0
       THEN ROUND((curr.sales - prev.sales) / prev.sales * 100, 1)
       ELSE NULL END                           AS sales_delta_pct,
  curr.margin - prev.margin                    AS margin_delta_pp,
  curr.refund_pct, curr.acos, curr.bsr
FROM s curr
LEFT JOIN s prev
  ON prev.marketplace = curr.marketplace
 AND prev.asin        = curr.asin
 AND prev.month       = TO_CHAR((TO_DATE(curr.month,'YYYY-MM') - INTERVAL '1 month'), 'YYYY-MM');

-- Watchlist готовий для Metabase
CREATE OR REPLACE VIEW v_watchlist AS
SELECT
  i.month, i.marketplace, i.asin, i.primary_sku, i.name,
  array_to_string(i.trigger_tags, ', ') AS triggers,
  i.severity,
  i.explanation,
  i.suggested_action,
  i.delta_summary
FROM insights i
ORDER BY i.month DESC, i.severity DESC;
