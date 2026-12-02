import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Database, Upload, FileSpreadsheet, Loader2, Plus, RefreshCw,
  AlertTriangle, CheckCircle2,
} from "lucide-react";
import { toast } from "sonner";

const CHUNK_SIZE = 500;
const TECH_NAMES = ["id", "imported_at", "import_batch_id", "import_file"];

type TableKey = "batiments_n1" | "batiments_n2" | "batiments_n3";
type ColumnType = "text" | "integer" | "numeric";

const TABLE_OPTIONS: { table: TableKey; niveau: string }[] = [
  { table: "batiments_n1", niveau: "Primaire" },
  { table: "batiments_n2", niveau: "Collège" },
  { table: "batiments_n3", niveau: "Lycée" },
];

interface DbColumn {
  name: string;
  data_type: string;
  insertable: boolean;
}

interface TableStatus {
  label: string;
  exists: boolean;
  rows: number;
  columns: DbColumn[];
}

interface SheetData {
  name: string;
  rows: any[][];
  startRow: number; // n° Excel (1 = première ligne) de rows[0]
}

interface ImportResult {
  inserted: number;
  deleted: number;
  skipped: number;
  blank: number;
  errors: string[];
  failed: string;
}

// ─── API Django ─────────────────────────────────────────────
const DJANGO_BASE_URL = "https://dpe-men.mg";

async function canevasApi<T = any>(path: string, body?: Record<string, any>): Promise<T> {
  let headers: Record<string, string> | undefined;
  if (body) {
    const csrfResponse = await fetch(`${DJANGO_BASE_URL}/sig/csrf/`, {
      credentials: "include",
    });
    if (!csrfResponse.ok) {
      throw new Error(`Impossible de récupérer le CSRF (${csrfResponse.status})`);
    }
    const csrfData = await csrfResponse.json();
    if (!csrfData?.csrfToken || typeof csrfData.csrfToken !== "string") {
      throw new Error("Token CSRF Django invalide ou absent.");
    }
    headers = {
      "Content-Type": "application/json",
      "X-CSRFToken": csrfData.csrfToken,
    };
  }

  const res = await fetch(`${DJANGO_BASE_URL}/ors/canevas/${path}`, {
    method: body ? "POST" : "GET",
    credentials: "include",
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (res.status === 401) {
    throw new Error("Session non reconnue (401). Reconnectez-vous.");
  }
  if (res.status === 403) throw new Error("Accès réservé aux superusers (403).");
  if (res.status === 404 && !data) {
    throw new Error("Route /ors/canevas/ introuvable côté Django.");
  }
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || `Erreur serveur (${res.status})`);
  }
  return data as T;
}

// ─── Helpers fichier ────────────────────────────────────────
const norm = (s: unknown) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

const NULL_TOKENS = new Set(["", "-", "--", "—", "–", "nan", "none", "null", "n/a", "na"]);

const hasValue = (c: unknown) => c !== null && c !== undefined && String(c).trim() !== "";
const rowHasData = (r: any[]) => Array.isArray(r) && r.some(hasValue);

const normCell = (v: any) => {
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return null;
    const p = (n: number) => String(n).padStart(2, "0");
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  return v ?? null;
};

const parseCsvLine = (line: string, sep: string): string[] => {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i + 1] === '"') {
      cur += '"';
      i++;
    } else if (ch === '"') inQuotes = !inQuotes;
    else if (ch === sep && !inQuotes) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
};

async function readSheets(file: File): Promise<SheetData[]> {
  const fname = file.name.toLowerCase();
  if (fname.endsWith(".csv") || fname.endsWith(".txt")) {
    const text = (await file.text()).replace(/^\uFEFF/, "");
    const lines = text.split(/\r?\n/);
    const first = lines.find((l) => l.trim()) ?? "";
    const count = (ch: string) => first.split(ch).length - 1;
    const sep = count(";") >= count(",") && count(";") >= count("\t") ? ";" : count("\t") > count(",") ? "\t" : ",";
    const rows = lines.map((l) => (l.trim() ? parseCsvLine(l, sep) : []));
    return [{ name: "CSV", rows, startRow: 1 }];
  }
  const XLSX = await import("xlsx");
  const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
  return wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const ref = ws["!ref"];
    const startRow = ref ? XLSX.utils.decode_range(ref).s.r + 1 : 1;
    const rows = XLSX.utils.sheet_to_json<any[]>(ws, {
      header: 1,
      raw: true,
      defval: null,
      blankrows: true,
    });
    return { name, rows: rows.map((r) => r.map(normCell)), startRow };
  }).filter((s) => s.rows.filter(rowHasData).length >= 2);
}

function detectHeaderRow(rows: any[][], known: Set<string>): number {
  let best = 0;
  let bestScore = -1;
  rows.slice(0, 40).forEach((row, i) => {
    const cells = row.filter(hasValue);
    if (cells.length < 2) return;
    const text = cells.filter(
      (c) => typeof c === "string" && isNaN(Number(String(c).replace(",", "."))),
    );
    if (text.length < cells.length * 0.6) return;
    const matches = text.filter((c) => known.has(norm(c))).length;
    const score = matches * 5 + text.length;
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

// Noms de colonnes SQL proposés à partir des en-têtes (uniques, snake_case sans accents)
function buildColumnNames(headers: string[]): string[] {
  const used = new Set<string>();
  return headers.map((h, i) => {
    if (!hasValue(h)) return "";
    let s = String(h)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    if (!s) s = `col_${i + 1}`;
    if (/^\d/.test(s)) s = `c_${s}`;
    s = s.slice(0, 56);
    if (TECH_NAMES.includes(s)) s = `${s}_src`;
    let name = s;
    let n = 2;
    while (used.has(name)) name = `${s}_${n++}`;
    used.add(name);
    return name;
  });
}

function inferType(name: string, values: unknown[]): ColumnType {
  if (/(^|_)(code|matricule|tel|telephone|phone|num|numero|cin|id)($|_)/.test(name)) return "text";
  let seen = 0;
  let allInt = true;
  for (const v of values) {
    if (!hasValue(v)) continue;
    const s = String(v).trim().replace(/\s/g, "");
    if (NULL_TOKENS.has(s.toLowerCase())) continue;
    seen++;
    if (/^-?\d+$/.test(s)) {
      if (/^-?0\d/.test(s)) return "text"; // zéros initiaux : on garde le texte
      if (s.length > 9) allInt = false;
      continue;
    }
    if (/^-?\d+([.,]\d+)?$/.test(s)) {
      allInt = false;
      continue;
    }
    return "text";
  }
  if (seen === 0) return "text";
  return allInt ? "integer" : "numeric";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ─── Composant ──────────────────────────────────────────────
function CanevasBatimentsImport() {
  const [status, setStatus] = useState<Record<string, TableStatus> | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [statusError, setStatusError] = useState("");

  const [table, setTable] = useState<TableKey>("batiments_n2");
  const [file, setFile] = useState<File | null>(null);
  const [sheets, setSheets] = useState<SheetData[]>([]);
  const [sheetName, setSheetName] = useState("");
  const [headerRow, setHeaderRow] = useState(0);
  const [parsing, setParsing] = useState(false);
  const [mapping, setMapping] = useState<Record<number, string>>({});
  const [typeOverrides, setTypeOverrides] = useState<Record<number, ColumnType>>({});
  const [mode, setMode] = useState<"replace" | "append">("replace");
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const tableInfo = status?.[table];
  const insertable = useMemo(
    () => (tableInfo?.columns ?? []).filter((c) => c.insertable),
    [tableInfo],
  );

  const sheet = useMemo(() => sheets.find((s) => s.name === sheetName) ?? null, [sheets, sheetName]);

  const headers = useMemo(
    () => (sheet ? (sheet.rows[headerRow] ?? []).map((c) => String(c ?? "").trim()) : []),
    [sheet, headerRow],
  );

  const dataRows = useMemo(() => {
    if (!sheet) return [];
    const rows = sheet.rows.slice(headerRow + 1);
    let last = rows.length - 1;
    while (last >= 0 && !rowHasData(rows[last])) last--;
    return rows.slice(0, last + 1);
  }, [sheet, headerRow]);

  const sheetRowBase = sheet ? sheet.startRow + headerRow + 1 : 0;
  const proposedNames = useMemo(() => buildColumnNames(headers), [headers]);

  // Types proposés si la table doit être créée depuis le fichier
  const proposedTypes = useMemo(() => {
    const sample = dataRows.slice(0, 3000);
    return headers.map((_, i) =>
      proposedNames[i] ? inferType(proposedNames[i], sample.map((r) => r[i])) : "text",
    ) as ColumnType[];
  }, [headers, proposedNames, dataRows]);

  // ─── Statut des tables ───
  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    setStatusError("");
    try {
      const res = await canevasApi<{ tables: Record<string, TableStatus> }>("status/");
      setStatus(res.tables);
    } catch (e: any) {
      setStatus(null);
      setStatusError(e?.message || "Impossible de lire l'état des tables");
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  // ─── Mapping automatique (en-têtes → colonnes de la table) ───
  useEffect(() => {
    if (!headers.length || !tableInfo?.exists) {
      setMapping({});
      return;
    }
    const names = new Set(insertable.map((c) => c.name));
    const byNorm = new Map(insertable.map((c) => [norm(c.name), c.name]));
    const used = new Set<string>();
    const next: Record<number, string> = {};
    headers.forEach((h, i) => {
      if (!hasValue(h)) return;
      const candidates = [proposedNames[i], byNorm.get(norm(h))];
      const found = candidates.find((c) => c && names.has(c) && !used.has(c));
      if (found) {
        next[i] = found;
        used.add(found);
      }
    });
    setMapping(next);
  }, [headers, proposedNames, insertable, tableInfo?.exists]);

  // ─── Choix du fichier ───
  const resetFile = () => {
    setFile(null);
    setSheets([]);
    setSheetName("");
    setHeaderRow(0);
    setMapping({});
    setTypeOverrides({});
    setResult(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const pickSheet = (list: SheetData[], name: string, tableKey: TableKey) => {
    const target = list.find((s) => s.name === name) ?? list[0];
    if (!target) return;
    const cols = status?.[tableKey]?.columns ?? [];
    const known = new Set(cols.filter((c) => c.insertable).map((c) => norm(c.name)));
    setSheetName(target.name);
    setHeaderRow(detectHeaderRow(target.rows, known));
    setTypeOverrides({});
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setResult(null);
    setParsing(true);
    try {
      if (/\.(xlsx|xls)$/i.test(f.name)) {
        toast.info("Lecture du fichier Excel… cela peut prendre quelques secondes.");
        await sleep(30);
      }
      const list = await readSheets(f);
      if (list.length === 0) {
        toast.error("Aucune feuille exploitable dans ce fichier");
        resetFile();
        return;
      }
      // Feuille de départ : « BASE » / « CANEVAS » dans le nom, sinon la plus longue
      const preferred =
        list.find((s) => /base|canevas|caneva/i.test(s.name)) ??
        [...list].sort((a, b) => b.rows.length - a.rows.length)[0];
      setFile(f);
      setSheets(list);
      pickSheet(list, preferred.name, table);
      toast.success(`${list.length} feuille${list.length > 1 ? "s" : ""} lue${list.length > 1 ? "s" : ""}`);
    } catch (err: any) {
      toast.error(`Lecture impossible : ${err?.message || err}`);
      resetFile();
    } finally {
      setParsing(false);
    }
  };

  const changeTable = (t: TableKey) => {
    setTable(t);
    setResult(null);
    if (sheet) pickSheet(sheets, sheet.name, t);
  };

  // ─── Création de la table depuis le fichier ───
  const createTable = async () => {
    const cols = headers
      .map((h, i) => ({
        name: proposedNames[i],
        type: typeOverrides[i] ?? proposedTypes[i],
      }))
      .filter((c) => c.name);
    if (cols.length === 0) {
      toast.error("Aucun en-tête de colonne détecté");
      return;
    }
    setCreating(true);
    try {
      await canevasApi("create-table/", { table, columns: cols });
      toast.success(`Table ${table} créée (${cols.length} colonnes)`);
      await loadStatus();
    } catch (e: any) {
      toast.error(e?.message || "Création impossible");
    } finally {
      setCreating(false);
    }
  };

  // ─── Import ───
  const mappedEntries = useMemo(
    () =>
      Object.entries(mapping)
        .filter(([, col]) => col)
        .map(([idx, col]) => ({ index: Number(idx), col })),
    [mapping],
  );
  const duplicateTargets = mappedEntries.length !== new Set(mappedEntries.map((m) => m.col)).size;
  const canImport =
    !!sheet &&
    !!tableInfo?.exists &&
    mappedEntries.length > 0 &&
    dataRows.length > 0 &&
    !duplicateTargets &&
    !importing;

  const runImport = async () => {
    if (!canImport || !sheet) return;
    setConfirmOpen(false);
    setImporting(true);
    setProgress(0);
    setResult(null);
    const acc: ImportResult = { inserted: 0, deleted: 0, skipped: 0, blank: 0, errors: [], failed: "" };
    const batchId =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random()}`;
    const total = dataRows.length;
    try {
      for (let off = 0; off < total; off += CHUNK_SIZE) {
        const rows = dataRows
          .slice(off, off + CHUNK_SIZE)
          .map((r) => mappedEntries.map((m) => r[m.index] ?? null));
        const res = await canevasApi<{
          inserted: number;
          deleted: number;
          skipped: number;
          blank: number;
          errors: string[];
        }>("import/", {
          table,
          columns: mappedEntries.map((m) => m.col),
          rows,
          mode,
          isFirstChunk: off === 0,
          rowOffset: off,
          sheetRowBase,
          importBatchId: batchId,
          fileName: file?.name,
        });
        acc.inserted += res.inserted;
        acc.deleted += res.deleted;
        acc.skipped += res.skipped;
        acc.blank += res.blank ?? 0;
        if (acc.errors.length < 200) acc.errors.push(...(res.errors ?? []));
        setProgress(Math.round((Math.min(off + CHUNK_SIZE, total) / total) * 100));
        await sleep(40);
      }
    } catch (e: any) {
      acc.failed = e?.message || "Erreur inconnue";
    }
    setResult(acc);
    setImporting(false);
    setProgress(0);
    if (acc.failed) {
      toast.error(`Import interrompu : ${acc.failed}`);
    } else if (acc.skipped > 0) {
      toast.warning(`${acc.inserted} lignes importées, ${acc.skipped} ignorées`);
    } else {
      toast.success(`${acc.inserted} lignes importées dans ${table}`);
    }
    await loadStatus();
  };

  const startImport = () => {
    if (mode === "replace" && (tableInfo?.rows ?? 0) > 0) setConfirmOpen(true);
    else runImport();
  };

  const previewValue = (i: number) => {
    const row = dataRows.slice(0, 20).find((r) => hasValue(r[i]));
    return row ? String(row[i]) : "";
  };

  const tableMissing = !!status && !!tableInfo && !tableInfo.exists;

  // ─── Rendu ───
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <FileSpreadsheet className="w-5 h-5 text-primary" />
              Canevas bâtiments
            </CardTitle>
            <CardDescription>
              Importez les fichiers Excel du canevas dans batiments_n1, batiments_n2 ou batiments_n3.
              Une ligne du fichier correspond à un bâtiment existant.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={loadStatus} disabled={loadingStatus}>
            <RefreshCw className={`w-4 h-4 mr-1 ${loadingStatus ? "animate-spin" : ""}`} />
            Actualiser
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        {statusError && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>État des tables indisponible</AlertTitle>
            <AlertDescription className="text-xs">{statusError}</AlertDescription>
          </Alert>
        )}

        {/* 1. Table cible */}
        <div className="space-y-2">
          <Label className="text-sm font-semibold">1. Table cible</Label>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {TABLE_OPTIONS.map(({ table: t, niveau }) => {
              const info = status?.[t];
              const active = table === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => changeTable(t)}
                  disabled={importing}
                  className={`text-left p-3 rounded-lg border-2 transition-colors ${
                    active
                      ? "border-primary ring-2 ring-primary/20 bg-primary/5"
                      : "border-border hover:border-primary/40 bg-card"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold">{t}</span>
                    {active && <CheckCircle2 className="w-4 h-4 text-primary" />}
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">{niveau}</p>
                  <div className="mt-2">
                    {!info ? (
                      <Badge variant="outline" className="text-xs">
                        État inconnu
                      </Badge>
                    ) : info.exists ? (
                      <Badge variant="secondary" className="text-xs">
                        {info.rows.toLocaleString("fr-FR")} ligne{info.rows > 1 ? "s" : ""} ·{" "}
                        {info.columns.filter((c) => c.insertable).length} colonnes
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-xs text-destructive border-destructive/40">
                        Table absente
                      </Badge>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. Fichier */}
        <div className="space-y-2">
          <Label className="text-sm font-semibold">2. Fichier du canevas</Label>
          <div className="flex items-center gap-2">
            <Input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv,.txt"
              onChange={handleFile}
              disabled={parsing || importing}
              className="flex-1"
            />
            {file && (
              <Button variant="outline" size="sm" onClick={resetFile} disabled={importing}>
                Retirer
              </Button>
            )}
          </div>
          {parsing && (
            <p className="text-sm text-muted-foreground flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Analyse du fichier en cours…
            </p>
          )}
          {sheet && (
            <div className="flex flex-wrap items-end gap-4 p-3 rounded-md border bg-muted/20">
              <div className="space-y-1">
                <Label className="text-xs">Feuille</Label>
                <Select
                  value={sheetName}
                  onValueChange={(v) => pickSheet(sheets, v, table)}
                  disabled={importing}
                >
                  <SelectTrigger className="h-8 w-64 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sheets.map((s) => (
                      <SelectItem key={s.name} value={s.name}>
                        {s.name} ({s.rows.filter(rowHasData).length.toLocaleString("fr-FR")} lignes)
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Ligne des en-têtes</Label>
                <Input
                  type="number"
                  min={sheet.startRow}
                  className="h-8 w-28 text-sm"
                  value={sheet.startRow + headerRow}
                  onChange={(e) => {
                    const n = parseInt(e.target.value, 10);
                    if (Number.isFinite(n) && n >= sheet.startRow && n - sheet.startRow < sheet.rows.length) {
                      setHeaderRow(n - sheet.startRow);
                      setTypeOverrides({});
                    }
                  }}
                  disabled={importing}
                />
              </div>
              <p className="text-sm text-muted-foreground pb-1">
                <strong>{dataRows.length.toLocaleString("fr-FR")}</strong> lignes de données ·{" "}
                <strong>{headers.filter(hasValue).length}</strong> colonnes
              </p>
            </div>
          )}
        </div>

        {/* Table absente : création depuis le fichier */}
        {sheet && tableMissing && (
          <div className="space-y-3 p-4 rounded-lg border border-amber-300 bg-amber-500/5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold">La table {table} n'existe pas encore</p>
                <p className="text-xs text-muted-foreground">
                  Elle sera créée avec les colonnes du fichier (réplique du canevas), plus un
                  identifiant et les champs d'historique d'import. Ajustez les types si besoin.
                </p>
              </div>
              <Button onClick={createTable} disabled={creating}>
                {creating ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                ) : (
                  <Plus className="w-4 h-4 mr-2" />
                )}
                Créer {table}
              </Button>
            </div>
            <div className="border rounded-lg overflow-auto max-h-64 bg-background">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>En-tête du fichier</TableHead>
                    <TableHead>Colonne SQL</TableHead>
                    <TableHead>Type</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {headers.map((h, i) =>
                    proposedNames[i] ? (
                      <TableRow key={i}>
                        <TableCell className="text-xs font-medium">{h}</TableCell>
                        <TableCell className="text-xs font-mono">{proposedNames[i]}</TableCell>
                        <TableCell>
                          <Select
                            value={typeOverrides[i] ?? proposedTypes[i]}
                            onValueChange={(v) =>
                              setTypeOverrides((p) => ({ ...p, [i]: v as ColumnType }))
                            }
                          >
                            <SelectTrigger className="h-7 w-32 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="text">text</SelectItem>
                              <SelectItem value="integer">integer</SelectItem>
                              <SelectItem value="numeric">numeric</SelectItem>
                            </SelectContent>
                          </Select>
                        </TableCell>
                      </TableRow>
                    ) : null,
                  )}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        {/* 3. Correspondance des colonnes */}
        {sheet && tableInfo?.exists && (
          <div className="space-y-2">
            <Label className="text-sm font-semibold">3. Correspondance des colonnes</Label>
            <p className="text-xs text-muted-foreground">
              {mappedEntries.length} colonne{mappedEntries.length > 1 ? "s" : ""} associée
              {mappedEntries.length > 1 ? "s" : ""} sur {headers.filter(hasValue).length}. Les
              colonnes laissées sur « Ignorer » ne sont pas importées.
            </p>
            <div className="border rounded-lg overflow-auto max-h-72">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>En-tête du fichier</TableHead>
                    <TableHead>Exemple</TableHead>
                    <TableHead>Colonne de la table</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {headers.map((h, i) =>
                    hasValue(h) ? (
                      <TableRow key={i}>
                        <TableCell className="text-xs font-medium">{h}</TableCell>
                        <TableCell className="text-xs text-muted-foreground max-w-40 truncate">
                          {previewValue(i)}
                        </TableCell>
                        <TableCell>
                          <Select
                            value={mapping[i] || "_skip"}
                            onValueChange={(v) =>
                              setMapping((p) => ({ ...p, [i]: v === "_skip" ? "" : v }))
                            }
                            disabled={importing}
                          >
                            <SelectTrigger className="h-7 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="_skip">Ignorer</SelectItem>
                              {insertable.map((c) => (
                                <SelectItem key={c.name} value={c.name}>
                                  {c.name} ({c.data_type})
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                      </TableRow>
                    ) : null,
                  )}
                </TableBody>
              </Table>
            </div>
            {duplicateTargets && (
              <p className="text-xs text-destructive">
                Une même colonne de la table est ciblée par plusieurs en-têtes. Corrigez la
                correspondance avant d'importer.
              </p>
            )}
          </div>
        )}

        {/* 4. Import */}
        {sheet && tableInfo?.exists && (
          <div className="space-y-3">
            <Label className="text-sm font-semibold">4. Importer</Label>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant={mode === "replace" ? "default" : "outline"}
                size="sm"
                onClick={() => setMode("replace")}
                disabled={importing}
              >
                Remplacer le contenu
              </Button>
              <Button
                variant={mode === "append" ? "default" : "outline"}
                size="sm"
                onClick={() => setMode("append")}
                disabled={importing}
              >
                Ajouter aux lignes existantes
              </Button>
              <span className="text-xs text-muted-foreground">
                {mode === "replace"
                  ? `Les ${tableInfo.rows.toLocaleString("fr-FR")} lignes actuelles de ${table} seront supprimées avant l'import.`
                  : "Les lignes du fichier s'ajoutent à celles déjà présentes."}
              </span>
            </div>

            {importing && (
              <div className="h-2 w-full rounded bg-muted overflow-hidden">
                <div
                  className="h-full bg-primary transition-all"
                  style={{ width: `${progress}%` }}
                />
              </div>
            )}

            <Button onClick={startImport} disabled={!canImport} className="w-full" size="lg">
              {importing ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Import en cours… {progress}%
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4 mr-2" />
                  Importer {dataRows.length.toLocaleString("fr-FR")} lignes dans {table}
                </>
              )}
            </Button>
          </div>
        )}

        {/* Résultat */}
        {result && (
          <Alert variant={result.failed ? "destructive" : "default"}>
            {result.failed ? (
              <AlertTriangle className="h-4 w-4" />
            ) : (
              <Database className="h-4 w-4" />
            )}
            <AlertTitle>{result.failed ? "Import interrompu" : "Import terminé"}</AlertTitle>
            <AlertDescription className="text-xs space-y-2">
              <p>
                {result.inserted.toLocaleString("fr-FR")} lignes insérées
                {result.deleted > 0 && ` · ${result.deleted.toLocaleString("fr-FR")} anciennes lignes supprimées`}
                {result.skipped > 0 && ` · ${result.skipped.toLocaleString("fr-FR")} ignorées (erreurs)`}
                {result.blank > 0 && ` · ${result.blank.toLocaleString("fr-FR")} lignes vides`}
              </p>
              {result.failed && (
                <p>
                  {result.failed}
                  {result.inserted > 0 &&
                    " Une partie des lignes est déjà insérée : relancez l'import en mode « Remplacer le contenu » une fois le problème corrigé."}
                </p>
              )}
              {result.errors.length > 0 && (
                <div className="max-h-40 overflow-auto rounded border bg-background p-2 font-mono">
                  {result.errors.map((m, i) => (
                    <div key={i}>{m}</div>
                  ))}
                </div>
              )}
            </AlertDescription>
          </Alert>
        )}
      </CardContent>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Remplacer le contenu de {table} ?</DialogTitle>
            <DialogDescription>
              Les {(tableInfo?.rows ?? 0).toLocaleString("fr-FR")} lignes actuelles seront
              supprimées, puis remplacées par les {dataRows.length.toLocaleString("fr-FR")} lignes du
              fichier. Cette action est définitive.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              Annuler
            </Button>
            <Button onClick={runImport}>Remplacer et importer</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
export default CanevasBatimentsImport;
