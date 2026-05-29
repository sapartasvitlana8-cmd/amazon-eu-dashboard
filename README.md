# Amazon EU Dashboard з AI-watchlist

Автоматизація аналізу місячних P&L-звітів Amazon EU (7 ринків: DE/FR/ES/IT/NL/BE/PL) для брендів TESLYAR і MyFancyCraft. Sales-менеджер кидає CSV у форму → бачить оновлений дашборд з KPI, розрізом по країнах і 3-5 SKU, на які варто звернути увагу (з поясненнями GPT-4o-mini українською).

---

## Стек і чому

| Шар | Інструмент | Чому саме це |
|---|---|---|
| Оркестрація + ETL + AI | **n8n** (JavaScript Code nodes) | Уся логіка візуальна. Нетехнічний користувач може читати/модифікувати ноди. Майбутні звіти (PPC, ad spend, FBA stock тощо) підключаються тим самим патерном — новий workflow, ті ж кредентіали, нова Metabase-секція. |
| Сховище | **Postgres** | Уже підключений у n8n credentials. Metabase нативно читає. SQL VIEW зручно прораховують MoM-дельти на льоту. Масштабується на 12+ місяців історії без змін у ноди. |
| Дашборд | **Metabase у Docker** | Sales-friendly БІ-тул без коду. Зберігає дашборди, drill-down нативний, conditional formatting вбудовано. URL-based — користувач відкриває посилання, без логіну і встановлень. |
| LLM | **OpenAI GPT-4o-mini** | Натівний node у n8n (`@n8n/n8n-nodes-langchain.chainLlm` + `lmChatOpenAi`). Дешевий (~$0.01/запуск), достатньо для коротких пояснень. |

**Чому не Streamlit/pandas:** потребує Python-підтримки, важче переюзати для майбутніх звітів.
**Чому не Google Sheets/Looker Studio:** drill-down обмежений, AI-секція = статичний текст без зв'язку з БД.
**Чому не вбудована Metabase БД:** AI-watchlist потребує SQL-таблиці `insights` з JSON/arrays — потрібен повноцінний Postgres.

---

## AI-фіча: чому саме Watchlist

Обрано **варіант 2** з ТЗ (3-5 SKU з поясненнями), а не "MoM коментар" чи "Q&A".

**Чому actionable > описовий:** Sales-менеджер не питає "що змінилось?" — він бачить це на KPI блоці. Він питає "куди дивитись першим ділом?". Watchlist дає прямі цілі дії — 5 SKU з підсвіченою причиною і кроком "що перевірити".

**Двошарова логіка** (це і є "product thinking"):

1. **Детерміністичні правила в JS** знаходять кандидатів за severity:
   - `margin_drop`: ΔMargin ≤ -10 п.п. (+3 severity)
   - `refunds_high` / `refunds_spike`: refund% ≥ 8% або +5 п.п. MoM (+2)
   - `net_loss`: NetProfit < 0 при Sales > €100 (+4)
   - `acos_high` / `acos_spike`: ACOS > 35% або +15 п.п. (+2)
   - `sales_collapse`: ΔSales ≤ -40% з prev units ≥ 5 (+3)
   - Топ-5 за сумою severity.

2. **GPT-4o-mini пояснює українською** (на вхід — конкретні цифри March і April, тригери; на вихід — JSON `{explanation, suggested_action}`).

**Чому так, а не "LLM сам знайди":**
- **Прозоро**: правила в Code-ноді, видно чому SKU потрапив у список (audit trail).
- **Дешево**: 5 LLM-викликів замість одного гігантського промпта з 250 SKU.
- **Стабільно**: цифри з SQL, LLM лише формулює — менше галюцинацій.
- **Тюнінг**: пороги (10 п.п., 8%, тощо) можна правити без зміни промпта.

---

## Як запустити локально

### 1. Postgres схема (один раз)

Виконати [postgres/schema.sql](postgres/schema.sql) на своїй Postgres-БД (через DBeaver / psql / Supabase Studio тощо):

```bash
psql "$PG_CONNECTION_STRING" -f postgres/schema.sql
```

Створюються 3 таблиці (`facts`, `marketplace_totals`, `insights`) + 4 VIEW для Metabase (`v_portfolio_mom`, `v_country_breakdown`, `v_sku_mom`, `v_watchlist`).

### 2. n8n workflow

Workflow побудовано в n8n cloud. SDK-код для відтворення — у [n8n/workflow.ts](n8n/workflow.ts).

Перевірте у n8n UI:
- Credentials прив'язані до Postgres-нодів (4 шт) і OpenAI Chat Model (1 шт)
- Натисніть **Activate**, відкрийте посилання на форму (іконка з ланцюжком на CSV Upload Form)

### 3. Metabase у Docker 

```bash
docker compose up -d
# відкрити http://localhost:3000
```

При першому вході:
1. Створити admin-акаунт
2. **Add database** → **PostgreSQL**, заповнити Host/Port/DB/User/Password з тих самих credentials, що в n8n
3. Дочекатися Sync (1-2 хв)
4. Дивитись [metabase/DASHBOARD_SETUP.md](metabase/DASHBOARD_SETUP.md) — там готові SQL для 3 блоків (просто copy-paste у Saved Questions)

### 4. Обробити CSV

1. Відкрити URL форми (з n8n)
2. Перетягнути `march 2026.csv` і `april 2026.csv` (формат назви критичний — парсер витягує місяць з імені файлу регексом)
3. Натиснути **Обробити та оновити**
4. Через ~30 секунд (включно з 5 OpenAI-викликами) — повернутись у Metabase і бачити оновлений дашборд

---

## Особливості обробки даних

CSV-формат від Amazon має кілька нетривіальних квірків. Обробка — в одному JavaScript Code-ноді:

| Квірк | Як обробляється |
|---|---|
| `;` як separator, всі значення в `""` | Власний `parseCSVLine()` з підтримкою escaped quotes |
| BOM `﻿` на початку | Стрипається через regex |
| EU-числа: `"12 544,24"` | NBSP (` `), regular space і mangled `Â` видаляються; кома → крапка |
| Рядки-сабтотали маркетплейсів (`"Amazon.de"`, `"Amazon.fr"`...) | Окремий accumulator `allTotals[]`; ці рядки також скидують `currentMarketplace` для наступних SKU |
| Один ASIN — кілька SKU (різні варіації) | Дедупимо `(month, marketplace, asin)`, беремо primary = SKU з найбільшим Units |
| Дублікати ASIN між країнами | Це норма — PK = `(month, marketplace, asin)` |
| Назва файлу: `"march 2026.csv"`, `"april_2026.csv"`, регістр може варіюватись | Регекс `/(jan|feb|mar|apr|...)[a-z]*[\s_]+20(\d{2})/i` → формат `2026-04` |
| `Refund Ñost` (typo з кириличним Ñ) | Не потрібний для дашборду, але парсер працює по позиції колонок case-insensitively, якщо знадобиться |

**Особливий момент**: bulk INSERT у Postgres робиться через `jsonb_to_recordset(convert_from(decode($1, 'base64'), 'UTF8')::jsonb)`. Чому base64 — `queryReplacement` у n8n Postgres-ноді розрізає значення по комах, а JSON містить багато ком всередині. Base64-кодування одним рядком повністю обходить це, залишаючи декодування на стороні SQL. Одна транзакція замість 250+ окремих INSERT-ів.

---

## Як працював би інкрементальний імпорт у проді (не реалізовано)

Найпростіший шлях:

1. **Gmail Trigger** в n8n — на attachment з темою `"Amazon * report YYYY-MM"`.
2. Те саме тіло workflow — UPSERT по `(month, marketplace, asin)` ідемпотентний, повторні запуски не дублюють.
3. Telegram/Slack-нотифікація у кінці з посиланням на Metabase.

Альтернативи:
- **Google Drive Watch** — моніторинг папки `/amazon-reports/` через n8n.
- **Schedule Trigger** + SP-API (Amazon Selling Partner) для прямого pull без CSV.

Для очистки старих даних можна додати окремий workflow з `Schedule Trigger` (місячно) → `DELETE FROM facts WHERE month < TO_CHAR(NOW() - INTERVAL '24 months', 'YYYY-MM')`.

---

## Що додав би з більшим часом

- **PPC-інтеграція** (опціонально у ТЗ) — окремий парсер для `DE_*.csv`, `FR_*.csv`... → таблиця `ppc_facts(month, marketplace, asin, campaign, impressions, clicks, spend, sales_attributed)` → JOIN з `facts` для true ROAS на рівні SKU.
- **Trend-блок 12 місяців** — `LAG()` window functions у VIEW, line chart у Metabase замість тільки MoM.
- **Slack daily digest** — нотифікація з топ-3 watchlist-айтемів і прямим лінком на SKU в Metabase.
- **Anomaly alerts через webhook** — n8n Schedule trigger → перевірка чи з'явились нові severity ≥ 8 → Slack alert.
- **Translation layer** — переклад продуктових назв з DE/FR/IT в UA для кращого UX у watchlist.
- **A/B-тестування промпта** — два варіанти системного промпта (формальний vs розмовний) — Slack-голосування sales-команди за кращі формулювання.

---
