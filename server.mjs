import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, ".env") });

const PORT = Number(process.env.PORT) || 3847;
const AIRTABLE_ORIGIN = "https://api.airtable.com";

function getToken() {
  const t = process.env.AIRTABLE_PERSONAL_ACCESS_TOKEN?.trim();
  if (!t) {
    throw new Error("Set AIRTABLE_PERSONAL_ACCESS_TOKEN in .env next to server.mjs.");
  }
  return t;
}

/** @param {string} baseId */
function assertSafeBaseId(baseId) {
  const trimmed = String(baseId || "").trim();
  if (!/^app[a-zA-Z0-9]{14}$/.test(trimmed)) {
    throw new Error("Base ID must look like app + 14 alphanumeric characters (from the Airtable URL).");
  }
  return trimmed;
}

/**
 * @param {string} pathWithQuery
 * @param {string} token
 */
async function airtableFetch(pathWithQuery, token) {
  const url = new URL(pathWithQuery, AIRTABLE_ORIGIN);
  if (url.origin !== AIRTABLE_ORIGIN) {
    throw new Error("Blocked: only api.airtable.com is allowed.");
  }
  const res = await fetch(url.toString(), {
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  if (!res.ok) {
    const msg =
      (body && body.error && body.error.message) ||
      (body && body.message) ||
      res.statusText ||
      "Request failed";
    throw new Error(msg + " (" + res.status + ")");
  }
  return body;
}

/**
 * @param {string} baseId
 * @param {string} token
 */
async function fetchMetaTables(baseId, token) {
  return airtableFetch("/v0/meta/bases/" + encodeURIComponent(baseId) + "/tables", token);
}

/**
 * List all bases the token can access (id + name). Paginates when the API returns offset.
 * @param {string} token
 */
async function fetchAllBasesForToken(token) {
  /** @type {{ id: string, name?: string }[]} */
  const out = [];
  let offset = null;
  do {
    const q = new URLSearchParams();
    if (offset) q.set("offset", offset);
    const path = "/v0/meta/bases" + (q.toString() ? "?" + q.toString() : "");
    const body = await airtableFetch(path, token);
    const bases = body && Array.isArray(body.bases) ? body.bases : [];
    for (const b of bases) {
      if (b && typeof b.id === "string") out.push({ id: b.id, name: typeof b.name === "string" ? b.name : "" });
    }
    offset = body && typeof body.offset === "string" && body.offset ? body.offset : null;
  } while (offset);
  return out;
}

/**
 * @param {{ id: string, name?: string }[]} bases
 * @param {string} baseId
 */
function resolveBaseNameFromList(bases, baseId) {
  const hit = bases.find((b) => b.id === baseId);
  if (!hit) return null;
  const n = hit.name != null ? String(hit.name).trim() : "";
  return n || null;
}

/**
 * @param {string} baseId
 * @param {string} tableIdOrName
 * @param {string} token
 * @param {string | null} offset
 */
async function fetchRecordsPage(baseId, tableIdOrName, token, offset) {
  const q = new URLSearchParams({ pageSize: "100" });
  if (offset) q.set("offset", offset);
  const path =
    "/v0/" + encodeURIComponent(baseId) + "/" + encodeURIComponent(tableIdOrName) + "?" + q.toString();
  return airtableFetch(path, token);
}

/**
 * @param {string} baseId
 * @param {string} tableId
 * @param {string} token
 * @param {(msg: string) => void} onProgress
 */
async function fetchAllRecordsForTable(baseId, tableId, token, onProgress) {
  const records = [];
  let offset = null;
  do {
    onProgress("Loading records for table " + tableId + (offset ? " (paging)…" : "…"));
    const page = await fetchRecordsPage(baseId, tableId, token, offset);
    if (page.records && page.records.length) records.push.apply(records, page.records);
    offset = page.offset || null;
  } while (offset);
  return records;
}

/** @param {any[]} tables */
function buildTableMaps(tables) {
  const byId = new Map();
  const nameById = new Map();
  for (const t of tables) {
    byId.set(t.id, t);
    nameById.set(t.id, t.name || "");
  }
  return { byId, nameById };
}

/**
 * @param {any[]} tables
 * @param {Map<string, Set<string>> | null} linkedIdsByKey
 * @param {Map<string, Record<string, unknown>> | null} cellValuesByKey
 */
function buildExport(tables, linkedIdsByKey, cellValuesByKey) {
  const { nameById } = buildTableMaps(tables);
  const tableSummaries = tables.map((t) => ({
    tableId: t.id,
    tableName: t.name || "",
    fieldCount: (t.fields && t.fields.length) || 0,
  }));
  const fields = [];

  for (const table of tables) {
    const currentTableId = table.id;
    const currentTableName = table.name || "";
    const tableFields = table.fields || [];

    for (const field of tableFields) {
      const currentFieldId = field.id;
      const currentFieldName = field.name;
      const fieldType = field.type;
      const opts = field.options && typeof field.options === "object" ? field.options : {};

      let linkedToTableId = null;
      let linkedToTableName = null;
      let sourceFieldIdInOtherTable = null;

      if (fieldType === "multipleRecordLinks") {
        linkedToTableId = opts.linkedTableId || null;
        if (linkedToTableId) linkedToTableName = nameById.get(linkedToTableId) || null;
        sourceFieldIdInOtherTable = opts.inverseLinkFieldId || null;
      }

      const key = currentTableId + "::" + currentFieldName;
      let linkedRecordIds = null;
      if (linkedIdsByKey && linkedIdsByKey.has(key)) {
        linkedRecordIds = Array.from(linkedIdsByKey.get(key)).sort();
      }

      let cellValuesByRecordId = null;
      if (cellValuesByKey && cellValuesByKey.has(key)) {
        const raw = cellValuesByKey.get(key);
        cellValuesByRecordId = raw && Object.keys(raw).length ? raw : null;
      }

      fields.push({
        tableId: currentTableId,
        fieldId: currentFieldId,
        currentTable: currentTableId,
        currentField: currentFieldId,
        currentTableName,
        currentFieldName,
        fieldType,
        fieldOptions: Object.keys(opts).length ? opts : null,
        linkedToTableId,
        linkedToTableName,
        sourceFieldIdInOtherTable,
        linkedRecordIds,
        cellValuesByRecordId,
      });
    }
  }
  return { tables: tableSummaries, fields };
}

/**
 * @param {any[]} tables
 * @param {string} baseId
 * @param {string} token
 * @param {(msg: string) => void} onProgress
 */
async function collectRecordData(tables, baseId, token, onProgress) {
  /** @type {Map<string, Set<string>>} */
  const linkedIdsByKey = new Map();
  /** @type {Map<string, Record<string, unknown>>} */
  const cellValuesByKey = new Map();
  /** @type {Map<string, Set<string>>} */
  const linkFieldNamesByTable = new Map();

  for (const table of tables) {
    const names = new Set();
    for (const f of table.fields || []) {
      if (f.type === "multipleRecordLinks" && f.name) names.add(f.name);
    }
    linkFieldNamesByTable.set(table.id, names);
  }

  for (const table of tables) {
    const linkNames = linkFieldNamesByTable.get(table.id) || new Set();
    const records = await fetchAllRecordsForTable(baseId, table.id, token, onProgress);

    for (const rec of records) {
      const rid = rec.id;
      const recFields = rec.fields || {};
      for (const name of Object.keys(recFields)) {
        const val = recFields[name];
        const key = table.id + "::" + name;

        if (!cellValuesByKey.has(key)) cellValuesByKey.set(key, {});
        cellValuesByKey.get(key)[rid] = val;

        if (linkNames.has(name) && Array.isArray(val)) {
          if (!linkedIdsByKey.has(key)) linkedIdsByKey.set(key, new Set());
          const set = linkedIdsByKey.get(key);
          for (const id of val) {
            if (typeof id === "string" && id.startsWith("rec")) set.add(id);
          }
        }
      }
    }
  }
  return { linkedIdsByKey, cellValuesByKey };
}

/**
 * @param {string} baseId
 * @param {boolean} fetchRecordData
 */
async function inspectBase(baseId, fetchRecordData) {
  const token = getToken();
  let baseName = null;
  try {
    const basesList = await fetchAllBasesForToken(token);
    baseName = resolveBaseNameFromList(basesList, baseId);
  } catch {
    // Token may lack list-bases scope; schema export still works without a name.
    baseName = null;
  }

  const meta = await fetchMetaTables(baseId, token);
  const tables = meta.tables || [];
  if (!tables.length) {
    throw new Error("No tables returned for this base.");
  }

  let linkedMap = null;
  let cellValuesMap = null;
  if (fetchRecordData) {
    const data = await collectRecordData(tables, baseId, token, () => {});
    linkedMap = data.linkedIdsByKey;
    cellValuesMap = data.cellValuesByKey;
  }

  const built = buildExport(tables, linkedMap, cellValuesMap);
  return { baseId, baseName, tables: built.tables, fields: built.fields };
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  try {
    const host = req.headers.host || "localhost";
    const url = new URL(req.url || "/", "http://" + host);

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const filePath = path.join(__dirname, "index.html");
      const html = fs.readFileSync(filePath, "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/inspect") {
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 1_000_000) {
          sendJson(res, 413, { error: "Request body too large." });
          return;
        }
      }
      let body;
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        sendJson(res, 400, { error: "Invalid JSON body." });
        return;
      }

      try {
        const baseId = assertSafeBaseId(body.baseId);
        const fetchRecordData = Boolean(body.fetchRecordData);
        const result = await inspectBase(baseId, fetchRecordData);
        sendJson(res, 200, result);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        sendJson(res, 400, { error: msg });
      }
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    sendJson(res, 500, { error: msg });
  }
});

server.listen(PORT, () => {
  console.log("Airtable base inspector: http://localhost:" + PORT);
  console.log("Token: .env in this folder (AIRTABLE_PERSONAL_ACCESS_TOKEN).");
});
