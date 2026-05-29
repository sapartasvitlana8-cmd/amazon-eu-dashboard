# Metabase Dashboard Setup

Покрокова інструкція як зібрати дашборд після того, як Metabase під'єднано до Postgres.

## 0. Перевір що дані є

У Metabase: **Browse data → Postgres → facts**. Має бути ~250 рядків (у нашому датасеті: 122 для березня + 128 для квітня).
**marketplace_totals** → 14 рядків (7 ринків × 2 місяці).
**insights** → 5 рядків (топ-5 watchlist).

Якщо порожньо — workflow ще не запустився; повернись у n8n і виконай форму.

---

## 1. Створи нові Saved Questions

У Metabase: **+ New → SQL query → Database: твій Postgres**.

### Q1 — Sales (Apr) з MoM-дельтою

```sql
SELECT
  ROUND(curr.sales, 0) AS sales_apr,
  ROUND(prev.sales, 0) AS sales_mar,
  ROUND((curr.sales - prev.sales) / NULLIF(prev.sales, 0) * 100, 1) AS delta_pct
FROM v_portfolio_mom curr
LEFT JOIN v_portfolio_mom prev
  ON prev.month = TO_CHAR((TO_DATE(curr.month,'YYYY-MM') - INTERVAL '1 month'), 'YYYY-MM')
ORDER BY curr.month DESC
LIMIT 1;
```

**Visualization → Number**. Field: `sales_apr`. У Settings → Comparison: значення = `sales_mar`, label `"vs March"`.

### Q2 — Net Profit (Apr) з MoM

Той самий запит, але `net_profit` замість `sales`. Збережи як **"Net Profit (Apr) vs March"**.

### Q3 — Margin %

```sql
SELECT
  curr.margin_pct AS margin_apr,
  prev.margin_pct AS margin_mar,
  ROUND(curr.margin_pct - prev.margin_pct, 1) AS delta_pp
FROM v_portfolio_mom curr
LEFT JOIN v_portfolio_mom prev
  ON prev.month = TO_CHAR((TO_DATE(curr.month,'YYYY-MM') - INTERVAL '1 month'), 'YYYY-MM')
ORDER BY curr.month DESC
LIMIT 1;
```

### Q4 — Sales по країнах: Apr vs Mar (Bar Chart)

```sql
SELECT
  marketplace,
  month,
  sales
FROM v_country_breakdown
WHERE sales IS NOT NULL
ORDER BY marketplace, month;
```

**Visualization → Bar**. X-axis: `marketplace`. Y-axis: `sales`. Series: `month`. Display: Grouped.

### Q5 — Country MoM (таблиця для Блоку 2)

```sql
SELECT
  marketplace                                              AS "Ринок",
  ROUND(sales, 0)                                          AS "Sales Apr (€)",
  sales_delta_pct                                          AS "Δ Sales %",
  ROUND(net_profit, 0)                                     AS "Net Profit Apr (€)",
  profit_delta_pct                                         AS "Δ Profit %",
  ROUND(margin_pct, 1)                                     AS "Margin %",
  ROUND(margin_delta_pp, 1)                                AS "Δ Margin п.п."
FROM v_country_breakdown
WHERE month = (SELECT MAX(month) FROM v_country_breakdown)
ORDER BY sales DESC NULLS LAST;
```

**Visualization → Table**.

**Conditional formatting** (Settings → Conditional formatting):
- `Δ Sales %` < 0 → червоний background, > 0 → зелений
- `Δ Profit %` теж
- `Margin %` < 0 → червоний text

### Q6 — Top SKU drill-down (параметризований)

```sql
SELECT
  primary_sku                                              AS "SKU",
  asin                                                     AS "ASIN",
  LEFT(name, 60)                                           AS "Назва",
  units                                                    AS "Units",
  ROUND(sales, 0)                                          AS "Sales (€)",
  ROUND(net_profit, 0)                                     AS "Net Profit (€)",
  ROUND(margin, 1)                                         AS "Margin %",
  sales_delta_pct                                          AS "Δ Sales %",
  ROUND(margin_delta_pp, 1)                                AS "Δ Margin п.п."
FROM v_sku_mom
WHERE marketplace = {{country}}
  AND month = (SELECT MAX(month) FROM v_sku_mom)
ORDER BY sales DESC NULLS LAST
LIMIT 10;
```

Біля `{{country}}` Metabase запитає тип параметра — обрати **Text** → **Required** → дефолтне значення `Amazon.de`.

### Q7 — AI Watchlist (Блок 3)

```sql
SELECT
  primary_sku                                              AS "SKU",
  marketplace                                              AS "Ринок",
  LEFT(name, 50)                                           AS "Назва",
  triggers                                                 AS "Тригери",
  severity                                                 AS "Severity",
  explanation                                              AS "Що сталось",
  suggested_action                                         AS "Що зробити"
FROM v_watchlist
WHERE month = (SELECT MAX(month) FROM v_watchlist)
ORDER BY severity DESC
LIMIT 5;
```

**Visualization → Table**. Розширити колонки "Що сталось" і "Що зробити" — це головне.

---

## 2. Збери дашборд

**+ New → Dashboard** → ім'я "Amazon EU — Огляд квітень 2026".

Розкладка (зверху вниз):
```
┌──────────┬──────────┬──────────┬──────────┐
│  Q1 Sales│Q2 Profit │ Q3 Margin│ (вільне) │  ← 4 KPI картки в одну лінію
└──────────┴──────────┴──────────┴──────────┘
┌─────────────────────────────────────────────┐
│  Q4 Sales по країнах: Apr vs Mar (Bar)       │
└─────────────────────────────────────────────┘
┌─────────────────────────────────────────────┐
│  Q5 Country MoM (таблиця, click-throgh)      │
└─────────────────────────────────────────────┘
┌─────────────────────────────────────────────┐
│  Q6 Top SKU in {{country}}                   │
└─────────────────────────────────────────────┘
┌─────────────────────────────────────────────┐
│  Q7 🔍 На що звернути увагу (AI Watchlist)   │
└─────────────────────────────────────────────┘
```

### Drill-down налаштування

На таблиці Q5 (Country MoM): **Edit → Click behavior** → колонка `Ринок` → **Update a dashboard filter** → пов'язати з параметром `country` у Q6.

Тепер клік по `Amazon.de` у Q5 миттєво оновлює Q6 на top SKU у Німеччині.

### Сторінка налаштувань

- Dashboard → **Settings → Auto-refresh** → 5 хвилин (опціонально, для production)
- Public sharing → Enable → копіювати public URL для sales-команди (читання без логіну).

---

## Демо-flow для Loom (3-5 хв)

1. **0:00-0:30** — Відкрити CSV у редакторі: показати "європейський формат" (`;` розділ, кома десяткова, `Â ` як thousands separator).
2. **0:30-1:00** — Відкрити n8n workflow, показати 12 нодів і структуру: Form → Parse → UPSERT facts/totals → SQL JOIN → Score → Loop+OpenAI → Save Insight.
3. **1:00-1:45** — Натиснути URL форми, перетягнути обидва CSV, Submit. Показати execution running в n8n.
4. **1:45-2:30** — Перейти у Metabase: показати KPI (Sales €X €Y vs Mar) → bar chart по країнах → клік по Amazon.de → drill-down до топ SKU.
5. **2:30-3:30** — AI Watchlist: пройтись по 1-2 SKU, прочитати explanation + suggested_action українською.
6. **3:30-4:00** — Коротко README: чому Metabase + n8n + Postgres; чому 2-шарова логіка watchlist (правила + LLM); що додав би.
