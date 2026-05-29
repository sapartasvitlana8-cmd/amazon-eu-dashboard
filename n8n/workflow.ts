import {
  workflow, node, trigger, sticky, newCredential,
  splitInBatches, nextBatch, languageModel, outputParser, expr
} from '@n8n/workflow-sdk';

const csvUploadForm = trigger({
  type: 'n8n-nodes-base.formTrigger',
  version: 2.5,
  config: {
    name: 'CSV Upload Form',
    parameters: {
      formTitle: 'Amazon EU — оновити дашборд',
      formDescription: 'Перетягніть місячні P&L CSV (один або кілька, формат "month YYYY.csv"). Після обробки відкрийте Metabase.',
      formFields: {
        values: [
          {
            fieldLabel: 'CSV звіти',
            fieldType: 'file',
            fieldName: 'reports',
            acceptFileTypes: '.csv',
            multipleFiles: true,
            requiredField: true
          }
        ]
      },
      responseMode: 'lastNode',
      options: {
        buttonLabel: 'Обробити та оновити',
        appendAttribution: false,
        respondWithOptions: {
          values: {
            respondWith: 'text',
            formSubmittedText: 'Готово! Дані оновлено в Postgres, AI-watchlist згенеровано. Відкрийте Metabase: http://localhost:3000'
          }
        }
      }
    },
    position: [240, 300]
  },
  output: [{ binary: { reports_0: { fileName: 'april 2026.csv', mimeType: 'text/csv' } } }]
});

const parseCsvNode = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Parse CSV facts and totals',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: 'function parseCSVLine(line, delim) { const result = []; let cur = ""; let inQuotes = false; for (let i = 0; i < line.length; i++) { const c = line[i]; if (inQuotes) { if (c === \'"\' && line[i+1] === \'"\') { cur += \'"\'; i++; } else if (c === \'"\') { inQuotes = false; } else { cur += c; } } else { if (c === \'"\') { inQuotes = true; } else if (c === delim) { result.push(cur); cur = ""; } else { cur += c; } } } result.push(cur); return result; } function cleanNum(s) { if (s == null) return null; const str = String(s).trim(); if (!str || str === "-" || str === "â") return null; const cleaned = str.replace(/[\\u00a0\\s]/g, "").replace(/Â/g, "").replace(",", "."); const n = parseFloat(cleaned); return isNaN(n) ? null : n; } function cleanInt(s) { const n = cleanNum(s); return n == null ? null : Math.round(n); } function extractMonth(fileName) { const m = /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\\s_]+20(\\d{2})/i.exec(fileName || ""); if (!m) return null; const map = { jan:"01", feb:"02", mar:"03", apr:"04", may:"05", jun:"06", jul:"07", aug:"08", sep:"09", oct:"10", nov:"11", dec:"12" }; return "20" + m[2] + "-" + map[m[1].toLowerCase()]; } const allFacts = []; const allTotals = []; const inputItem = $input.first(); const bin = inputItem.binary || {}; for (const key of Object.keys(bin)) { const file = bin[key]; const buf = await this.helpers.getBinaryDataBuffer(0, key); const text = buf.toString("utf-8").replace(/^\\uFEFF/, ""); const month = extractMonth(file.fileName); if (!month) continue; const lines = text.split(/\\r?\\n/).filter(l => l.trim().length > 0); if (lines.length < 2) continue; const rows = lines.map(l => parseCSVLine(l, ";")); const header = rows[0]; const col = (name) => header.findIndex(h => h.trim().toLowerCase() === name.toLowerCase()); const iAsin = col("ASIN"); const iSku = col("SKU"); const iUnits = col("Units"); const iSales = col("Sales"); const iRefunds = col("Refunds"); const iRefundPct = col("% Refunds"); const iAds = col("Ads"); const iPpc = col("Sponsored products (PPC)"); const iFees = col("Amazon fees"); const iCog = col("Cost of Goods"); const iVat = col("VAT"); const iGross = col("Gross profit"); const iNet = col("Net profit"); const iMargin = col("Margin"); const iRoi = col("ROI"); const iBsr = col("BSR"); const iSessions = col("Sessions"); const iAcos = col("Real ACOS"); const iAsp = col("Average Sales Price"); let currentMarketplace = null; for (let r = 1; r < rows.length; r++) { const row = rows[r]; if (!row || row.length < 3) continue; const firstCol = (row[0] || "").trim(); if (/^Amazon\\./i.test(firstCol)) { currentMarketplace = firstCol; allTotals.push({ month, marketplace: firstCol, units: cleanInt(row[iUnits]), sales: cleanNum(row[iSales]), refunds: cleanInt(row[iRefunds]), refund_pct: cleanNum(row[iRefundPct]), ads: cleanNum(row[iAds]), amazon_fees: cleanNum(row[iFees]), cog: cleanNum(row[iCog]), gross_profit: cleanNum(row[iGross]), net_profit: cleanNum(row[iNet]), margin: cleanNum(row[iMargin]), roi: cleanNum(row[iRoi]), sessions: cleanInt(row[iSessions]), acos: cleanNum(row[iAcos]) }); continue; } const asin = (row[iAsin] || "").trim(); const sku = (row[iSku] || "").trim(); if (!asin || !currentMarketplace) continue; allFacts.push({ month, marketplace: currentMarketplace, asin, primary_sku: sku || null, name: firstCol.substring(0, 500), units: cleanInt(row[iUnits]), sales: cleanNum(row[iSales]), refunds: cleanInt(row[iRefunds]), refund_pct: cleanNum(row[iRefundPct]), ads: cleanNum(row[iAds]), ppc: cleanNum(row[iPpc]), amazon_fees: cleanNum(row[iFees]), cog: cleanNum(row[iCog]), vat: cleanNum(row[iVat]), gross_profit: cleanNum(row[iGross]), net_profit: cleanNum(row[iNet]), margin: cleanNum(row[iMargin]), roi: cleanNum(row[iRoi]), bsr: cleanInt(row[iBsr]), sessions: cleanInt(row[iSessions]), acos: cleanNum(row[iAcos]), avg_sale_price: cleanNum(row[iAsp]) }); } } const factsMap = new Map(); for (const f of allFacts) { const k = f.month + "|" + f.marketplace + "|" + f.asin; const ex = factsMap.get(k); if (!ex || (f.units || 0) > (ex.units || 0)) factsMap.set(k, f); } const facts = Array.from(factsMap.values()); const factsB64 = Buffer.from(JSON.stringify(facts)).toString("base64"); const totalsB64 = Buffer.from(JSON.stringify(allTotals)).toString("base64"); return [{ json: { facts, totals: allTotals, factsB64, totalsB64, summary: { factsCount: facts.length, totalsCount: allTotals.length, months: [...new Set(facts.map(f => f.month))] } } }];'
    },
    position: [460, 300]
  },
  output: [{ facts: [], totals: [], factsB64: 'eyJtb250aCI6...', totalsB64: 'eyJtb250aCI6...', summary: { factsCount: 250, totalsCount: 14, months: ['2026-03', '2026-04'] } }]
});

const upsertFacts = node({
  type: 'n8n-nodes-base.postgres',
  version: 2.6,
  config: {
    name: 'Upsert Facts bulk',
    parameters: {
      operation: 'executeQuery',
      query: [
        "INSERT INTO facts (month, marketplace, asin, primary_sku, name, units, sales, refunds, refund_pct, ads, ppc, amazon_fees, cog, vat, gross_profit, net_profit, margin, roi, bsr, sessions, acos, avg_sale_price)",
        "SELECT r.month, r.marketplace, r.asin, r.primary_sku, r.name, r.units, r.sales, r.refunds, r.refund_pct, r.ads, r.ppc, r.amazon_fees, r.cog, r.vat, r.gross_profit, r.net_profit, r.margin, r.roi, r.bsr, r.sessions, r.acos, r.avg_sale_price",
        "FROM jsonb_to_recordset(convert_from(decode($1, 'base64'), 'UTF8')::jsonb) AS r(",
        "  month text, marketplace text, asin text, primary_sku text, name text,",
        "  units int, sales numeric, refunds int, refund_pct numeric,",
        "  ads numeric, ppc numeric, amazon_fees numeric, cog numeric, vat numeric,",
        "  gross_profit numeric, net_profit numeric, margin numeric, roi numeric,",
        "  bsr int, sessions int, acos numeric, avg_sale_price numeric)",
        "ON CONFLICT (month, marketplace, asin) DO UPDATE SET",
        "  primary_sku = EXCLUDED.primary_sku, name = EXCLUDED.name, units = EXCLUDED.units,",
        "  sales = EXCLUDED.sales, refunds = EXCLUDED.refunds, refund_pct = EXCLUDED.refund_pct,",
        "  ads = EXCLUDED.ads, ppc = EXCLUDED.ppc, amazon_fees = EXCLUDED.amazon_fees,",
        "  cog = EXCLUDED.cog, vat = EXCLUDED.vat,",
        "  gross_profit = EXCLUDED.gross_profit, net_profit = EXCLUDED.net_profit,",
        "  margin = EXCLUDED.margin, roi = EXCLUDED.roi, bsr = EXCLUDED.bsr,",
        "  sessions = EXCLUDED.sessions, acos = EXCLUDED.acos, avg_sale_price = EXCLUDED.avg_sale_price"
      ].join('\n'),
      options: {
        queryReplacement: expr("={{ $json.factsB64 }}"),
        queryBatching: 'single'
      }
    },
    credentials: { postgres: newCredential('Postgres') },
    position: [680, 200]
  },
  output: [{ rowsAffected: 250 }]
});

const upsertTotals = node({
  type: 'n8n-nodes-base.postgres',
  version: 2.6,
  config: {
    name: 'Upsert Marketplace Totals bulk',
    parameters: {
      operation: 'executeQuery',
      query: [
        "INSERT INTO marketplace_totals (month, marketplace, units, sales, refunds, refund_pct, ads, amazon_fees, cog, gross_profit, net_profit, margin, roi, sessions, acos)",
        "SELECT r.month, r.marketplace, r.units, r.sales, r.refunds, r.refund_pct, r.ads, r.amazon_fees, r.cog, r.gross_profit, r.net_profit, r.margin, r.roi, r.sessions, r.acos",
        "FROM jsonb_to_recordset(convert_from(decode($1, 'base64'), 'UTF8')::jsonb) AS r(",
        "  month text, marketplace text, units int, sales numeric, refunds int, refund_pct numeric,",
        "  ads numeric, amazon_fees numeric, cog numeric,",
        "  gross_profit numeric, net_profit numeric, margin numeric, roi numeric,",
        "  sessions int, acos numeric)",
        "ON CONFLICT (month, marketplace) DO UPDATE SET",
        "  units = EXCLUDED.units, sales = EXCLUDED.sales, refunds = EXCLUDED.refunds,",
        "  refund_pct = EXCLUDED.refund_pct, ads = EXCLUDED.ads,",
        "  amazon_fees = EXCLUDED.amazon_fees, cog = EXCLUDED.cog,",
        "  gross_profit = EXCLUDED.gross_profit, net_profit = EXCLUDED.net_profit,",
        "  margin = EXCLUDED.margin, roi = EXCLUDED.roi,",
        "  sessions = EXCLUDED.sessions, acos = EXCLUDED.acos"
      ].join('\n'),
      options: {
        queryReplacement: expr("={{ $json.totalsB64 }}"),
        queryBatching: 'single'
      }
    },
    credentials: { postgres: newCredential('Postgres') },
    position: [680, 400]
  },
  output: [{ rowsAffected: 14 }]
});

const getCandidates = node({
  type: 'n8n-nodes-base.postgres',
  version: 2.6,
  config: {
    name: 'Get SKU candidates MoM compare',
    parameters: {
      operation: 'executeQuery',
      query: [
        "WITH latest AS (SELECT month FROM facts ORDER BY month DESC LIMIT 1),",
        "prev AS (SELECT TO_CHAR((TO_DATE((SELECT month FROM latest), 'YYYY-MM') - INTERVAL '1 month'), 'YYYY-MM') AS month)",
        "SELECT",
        "  c.marketplace, c.asin, c.primary_sku, c.name,",
        "  (SELECT month FROM latest) AS curr_month,",
        "  (SELECT month FROM prev) AS prev_month,",
        "  c.units AS curr_units, c.sales AS curr_sales, c.net_profit AS curr_net_profit,",
        "  c.margin AS curr_margin, c.refund_pct AS curr_refund_pct, c.acos AS curr_acos,",
        "  c.bsr AS curr_bsr, c.refunds AS curr_refunds,",
        "  p.units AS prev_units, p.sales AS prev_sales, p.net_profit AS prev_net_profit,",
        "  p.margin AS prev_margin, p.refund_pct AS prev_refund_pct, p.acos AS prev_acos,",
        "  p.bsr AS prev_bsr",
        "FROM facts c",
        "LEFT JOIN facts p ON p.marketplace = c.marketplace AND p.asin = c.asin",
        "  AND p.month = (SELECT month FROM prev)",
        "WHERE c.month = (SELECT month FROM latest)",
        "  AND c.units IS NOT NULL AND c.units > 0"
      ].join('\n'),
      options: { queryBatching: 'single' }
    },
    credentials: { postgres: newCredential('Postgres') },
    alwaysOutputData: true,
    position: [900, 300]
  },
  output: [{ marketplace: 'Amazon.de', asin: 'B0BRSMB6M9', primary_sku: 'BMT003', name: 'TESLYAR Wikinger', curr_month: '2026-04', prev_month: '2026-03', curr_units: 48, prev_units: 66 }]
});

const scoreCandidates = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Score and Rank Top-5 Watchlist',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: 'const items = $input.all(); const candidates = []; function deltaPct(curr, prev) { if (prev == null || prev === 0 || curr == null) return null; return ((curr - prev) / Math.abs(prev)) * 100; } function deltaAbs(curr, prev) { if (curr == null || prev == null) return null; return curr - prev; } for (const it of items) { const r = it.json; const triggers = []; let severity = 0; const deltaMargin = deltaAbs(Number(r.curr_margin), Number(r.prev_margin)); const deltaRefundPct = deltaAbs(Number(r.curr_refund_pct), Number(r.prev_refund_pct)); const deltaAcos = deltaAbs(Number(r.curr_acos), Number(r.prev_acos)); const deltaSalesPct = deltaPct(Number(r.curr_sales), Number(r.prev_sales)); if (deltaMargin != null && deltaMargin <= -10) { triggers.push("margin_drop"); severity += 3; } if (r.curr_refund_pct != null && Number(r.curr_refund_pct) >= 8) { triggers.push("refunds_high"); severity += 2; } if (deltaRefundPct != null && deltaRefundPct >= 5) { triggers.push("refunds_spike"); severity += 2; } if (r.curr_net_profit != null && Number(r.curr_net_profit) < 0 && r.curr_sales != null && Number(r.curr_sales) > 100) { triggers.push("net_loss"); severity += 4; } if (r.curr_acos != null && Number(r.curr_acos) > 35) { triggers.push("acos_high"); severity += 2; } if (deltaAcos != null && deltaAcos > 15) { triggers.push("acos_spike"); severity += 2; } if (deltaSalesPct != null && deltaSalesPct <= -40 && Number(r.prev_units) >= 5) { triggers.push("sales_collapse"); severity += 3; } if (severity === 0) continue; const candidate = { month: r.curr_month, marketplace: r.marketplace, asin: r.asin, primary_sku: r.primary_sku, name: r.name, triggers, severity, curr_metrics: { units: r.curr_units, sales: Number(r.curr_sales), net_profit: Number(r.curr_net_profit), margin_pct: Number(r.curr_margin), refund_pct: Number(r.curr_refund_pct), acos: Number(r.curr_acos), bsr: r.curr_bsr }, prev_metrics: { units: r.prev_units, sales: Number(r.prev_sales), net_profit: Number(r.prev_net_profit), margin_pct: Number(r.prev_margin), refund_pct: Number(r.prev_refund_pct), acos: Number(r.prev_acos), bsr: r.prev_bsr }, deltas: { margin_pp: deltaMargin == null ? null : Number(deltaMargin.toFixed(1)), refund_pp: deltaRefundPct == null ? null : Number(deltaRefundPct.toFixed(1)), acos_pp: deltaAcos == null ? null : Number(deltaAcos.toFixed(1)), sales_pct: deltaSalesPct == null ? null : Number(deltaSalesPct.toFixed(1)) } }; candidates.push({ json: candidate }); } candidates.sort((a, b) => b.json.severity - a.json.severity); return candidates.slice(0, 5);'
    },
    position: [1120, 300]
  },
  output: [{ month: '2026-04', marketplace: 'Amazon.de', asin: 'B0BRSMB6M9', primary_sku: 'BMT003' }]
});

const loopOverCandidates = splitInBatches({
  version: 3,
  config: {
    name: 'Loop Top-5 SKUs',
    parameters: { batchSize: 1 },
    position: [1340, 300]
  }
});

const openAiModel = languageModel({
  type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
  version: 1.3,
  config: {
    name: 'GPT-4o mini UA insight',
    parameters: {
      model: { __rl: true, mode: 'list', value: 'gpt-4o-mini' },
      responsesApiEnabled: false,
      options: {
        temperature: 0.3,
        responseFormat: 'json_object'
      }
    },
    credentials: { openAiApi: newCredential('OpenAI account') },
    position: [1560, 500]
  }
});

const watchlistOutputParser = outputParser({
  type: '@n8n/n8n-nodes-langchain.outputParserStructured',
  version: 1.3,
  config: {
    name: 'JSON schema explanation and action',
    parameters: {
      schemaType: 'fromJson',
      jsonSchemaExample: '{"explanation": "Маржа впала з +5% до -2% (-7 п.п.), продажі знизились на 15%.", "suggested_action": "Перевірити останні негативні відгуки за квітень."}'
    },
    position: [1780, 500]
  }
});

const generateExplanation = node({
  type: '@n8n/n8n-nodes-langchain.chainLlm',
  version: 1.9,
  config: {
    name: 'Generate Watchlist Explanation UA',
    parameters: {
      promptType: 'define',
      text: expr("Дані SKU для аналізу (JSON):\n{{ JSON.stringify($json) }}\n\nПоясни sales-менеджеру українською коротко (1-2 речення з конкретними цифрами) чому цей SKU потребує уваги. В suggested_action — 1 речення, що конкретно перевірити або зробити далі."),
      hasOutputParser: true,
      messages: {
        messageValues: [
          {
            type: 'SystemMessagePromptTemplate',
            message: "Ти аналітик Amazon-продажів TESLYAR/MyFancyCraft (дерев'яні товари на 7 ринках EU). Поясни українською: коротко, конкретно, з цифрами з вхідних даних. Не вигадуй цифр. Не повторюй назву SKU/маркетплейсу — вони вже відомі. Формат: JSON з полями explanation та suggested_action."
          }
        ]
      }
    },
    subnodes: {
      model: openAiModel,
      outputParser: watchlistOutputParser
    },
    position: [1560, 300]
  },
  output: [{ output: { explanation: 'Маржа впала на 7 п.п.', suggested_action: 'Перевірити повернення' } }]
});

const buildInsightBlob = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Pack Insight to base64',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: 'const candidate = $("Loop Top-5 SKUs").item.json; const llm = $input.first().json.output || $input.first().json; const blob = { month: candidate.month, marketplace: candidate.marketplace, asin: candidate.asin, primary_sku: candidate.primary_sku, name: candidate.name, triggers: candidate.triggers, severity: candidate.severity, delta_summary: { curr: candidate.curr_metrics, prev: candidate.prev_metrics, deltas: candidate.deltas }, explanation: llm.explanation, suggested_action: llm.suggested_action }; return [{ json: { blob, b64: Buffer.from(JSON.stringify(blob)).toString("base64") } }];'
    },
    position: [1780, 300]
  },
  output: [{ blob: {}, b64: 'eyJ...' }]
});

const saveInsight = node({
  type: 'n8n-nodes-base.postgres',
  version: 2.6,
  config: {
    name: 'Save Insight',
    parameters: {
      operation: 'executeQuery',
      query: [
        "WITH src AS (SELECT convert_from(decode($1, 'base64'), 'UTF8')::jsonb AS j)",
        "INSERT INTO insights (month, marketplace, asin, primary_sku, name, trigger_tags, severity, delta_summary, explanation, suggested_action)",
        "SELECT",
        "  src.j->>'month', src.j->>'marketplace', src.j->>'asin',",
        "  src.j->>'primary_sku', src.j->>'name',",
        "  ARRAY(SELECT jsonb_array_elements_text(src.j->'triggers')),",
        "  (src.j->>'severity')::numeric, src.j->'delta_summary',",
        "  src.j->>'explanation', src.j->>'suggested_action'",
        "FROM src",
        "ON CONFLICT (month, marketplace, asin) DO UPDATE SET",
        "  primary_sku = EXCLUDED.primary_sku, name = EXCLUDED.name,",
        "  trigger_tags = EXCLUDED.trigger_tags, severity = EXCLUDED.severity,",
        "  delta_summary = EXCLUDED.delta_summary,",
        "  explanation = EXCLUDED.explanation,",
        "  suggested_action = EXCLUDED.suggested_action,",
        "  created_at = NOW()"
      ].join('\n'),
      options: {
        queryReplacement: expr("={{ $json.b64 }}"),
        queryBatching: 'single'
      }
    },
    credentials: { postgres: newCredential('Postgres') },
    position: [2000, 300]
  },
  output: [{ rowsAffected: 1 }]
});

export default workflow('amazon-eu-dashboard', 'Amazon EU — ETL + AI Watchlist')
  .add(csvUploadForm)
  .to(parseCsvNode)
  .to(upsertFacts)
  .to(getCandidates)
  .to(scoreCandidates)
  .to(loopOverCandidates
    .onEachBatch(generateExplanation.to(buildInsightBlob.to(saveInsight.to(nextBatch(loopOverCandidates)))))
  )
  .add(parseCsvNode)
  .to(upsertTotals);
