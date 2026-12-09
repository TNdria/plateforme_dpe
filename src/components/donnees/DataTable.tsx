import { useState, useMemo, useEffect } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Download,
  Search,
  SearchX,
  Filter,
  MapPin,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  FileSpreadsheet,
  FileText,
  Grid3x3,
  ArrowLeftRight,
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import * as XLSX from "xlsx";
import { cn } from "@/lib/utils";

interface Column {
  key: string;
  label: string;
  align?: "left" | "center" | "right";
  width?: number;
  render?: (value: any, row: any) => React.ReactNode;
}

const formatColumnLabel = (label: string) => {
  const normalized = label.trim().toUpperCase();

  const replacements: Array<[string, string]> = [
    ["EFF. ", "Effectifs "],
    ["EFF ", "Effectifs "],
    ["ENS. EN CLASSE", "Enseignants en classe"],
    ["ENS. FONCTIONNAIRES", "Enseignants fonctionnaires"],
    ["ENS. ENF", "Enseignants ENF"],
    ["PA FONCTIONNAIRES", "Personnel administratif fonctionnaire"],
    ["PA ENF", "Personnel administratif ENF"],
    ["PERSONNEL ADMINISTRATIF (PA)", "Personnel administratif (PA)"],
    ["PERSONNEL ADMINISTRATIF", "Personnel administratif"],
    ["TOTAL PERS.", "Total personnel"],
    ["TOTAL PERSONNEL", "Total personnel"],
    ["FONCTIONNAIRES", "Fonctionnaires"],
    ["CONTRACTUELS", "Contractuels"],
    ["QUALIFIÉ(E)S", "Qualifié(e)s"],
    ["FRAM SUB", "FRAM subventionné"],
    ["FRAM NON SUB", "FRAM non subventionné"],
    ["SDC BE", "SDC bon état"],
    ["SDC ME", "SDC moyen état"],
    ["TYPE_SOURCE_EAU", "Source d’eau"],
    ["TYPE_SOURCE_ELECTRICITE", "Source d’électricité"],
    ["CATEGORIE_COMMUNE", "Zone"],
    ["NOM_ETAB", "Établissement"],
    ["CODE_ETAB", "Code établissement"],
    ["CODE", "Code"],
    ["DREN", "DREN"],
    ["CISCO", "CISCO"],
    ["COMMUNE", "Commune"],
    ["ZAP", "ZAP"],
    ["FOKONTANY", "Fokontany"],
    ["PLACES", "Places"],
    ["EAU", "Eau"],
    ["ÉLECTRICITÉ", "Électricité"],
  ];

  let formatted = normalized;
  replacements.forEach(([from, to]) => {
    formatted = formatted.replace(from, to);
  });

  return formatted.replace(/\s+/g, " ").trim();
};

const getColumnWidth = (col: Column) => {
  if (col.width) return col.width;
  const displayLabel = formatColumnLabel(col.label);
  return Math.min(240, Math.max(96, displayLabel.length * 8 + 24));
};

const cellClass = (col: Column, isHeader: boolean) => {
  const base = "overflow-hidden text-ellipsis whitespace-nowrap";
  const align =
    col.align === "right" ? "text-right" : col.align === "center" ? "text-center" : "text-left";
  return `${base} ${align}`;
};

const stickyColClass = (isHeader: boolean, headerClassName?: string) =>
  cn(
    "sticky left-0",
    isHeader ? cn("z-40", headerClassName || "bg-muted/95") : "z-10 bg-background",
    "shadow-[2px_0_4px_-2px_rgba(0,0,0,0.15)]",
  );

interface DataTableProps {
  data: any[];
  columns: Column[];
  title: string;
  exportFilename?: string;
  /** Autorise le téléchargement (masqué/désactivé pour un visiteur non connecté). */
  canExport?: boolean;
  /** Revérifie côté serveur le périmètre chargé avant chaque export. */
  authorizeExport?: () => Promise<boolean>;
  pageSize?: number;
  headerClassName?: string;
  pageSizeOptions?: number[];
  hasAppliedFilter?: boolean;
  hasSelectedDren?: boolean;
  /**
   * Hauteur maximale de la zone de défilement du tableau (lignes). Doit être
   * une valeur bornée (px, vh, ...) — sans cela le conteneur grandit avec le
   * contenu, ne défile jamais lui-même, et l'entête "sticky" essaie alors de
   * se coller au haut de la fenêtre au lieu du haut du tableau, où elle se
   * retrouve masquée par l'entête sticky de la page. Défaut : 65vh.
   */
  maxHeight?: string | number;
  /** Fige la première colonne pendant le défilement horizontal. Défaut : true. */
  stickyFirstColumn?: boolean;
  /** Fige l'en-tête dans sa zone de défilement vertical. Défaut : true. */
  stickyHeader?: boolean;
}

const DataTable = ({
  data,
  columns,
  title,
  exportFilename = "export.csv",
  canExport = true,
  authorizeExport,
  pageSize = 10,
  headerClassName,
  pageSizeOptions = [10, 25, 50, 100],
  hasAppliedFilter = false,
  hasSelectedDren = false,
  maxHeight = "65vh",
  stickyFirstColumn = true,
  stickyHeader = true,
}: DataTableProps) => {
  const [search, setSearch] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(pageSize);
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportFormat, setExportFormat] = useState<"csv" | "xlsx">("xlsx");
  const [authorizingExport, setAuthorizingExport] = useState(false);
  // Affiche/masque les bordures de grille du tableau (lignes + colonnes),
  // utile pour bien distinguer les colonnes lorsqu'elles sont nombreuses.
  const [showGrid, setShowGrid] = useState(false);
  useEffect(() => {
    setCurrentPage(1);
  }, [data]);
  const filteredData = useMemo(() => {
    if (!search.trim()) return data;
    const searchLower = search.toLowerCase();
    return data.filter((row) =>
      columns.some((col) => {
        const value = row[col.key];
        return value?.toString().toLowerCase().includes(searchLower);
      }),
    );
  }, [data, search, columns]);

  // Une colonne dont aucune cellule ne contient de valeur (null / vide /
  // "-" / 0) dans tout le périmètre est considérée comme « non renseignée » :
  // on affiche « — » au lieu de 0 pour éviter des résultats trompeurs.
  const isPresentValue = (v: unknown) => {
    if (v === null || v === undefined) return false;
    const s = String(v).trim();
    if (s === "" || s === "-" || s === "0") return false;
    return true;
  };
  const emptyColumns = useMemo(() => {
    const set = new Set<string>();
    for (const col of columns) {
      const hasValue = data.some((row) => isPresentValue(row?.[col.key]));
      if (!hasValue) set.add(col.key);
    }
    return set;
  }, [data, columns]);

  // Largeur totale = somme des largeurs fixes de chaque colonne. Posée en
  // style inline sur <Table> (plutôt que `min-w-full` seul) pour empêcher le
  // navigateur de redistribuer l'espace excédentaire entre colonnes en
  // `table-layout: fixed`, ce qui romprait l'alignement voulu.
  const totalTableWidth = useMemo(
    () => columns.reduce((sum, col) => sum + getColumnWidth(col), 0),
    [columns],
  );

  const totalPages = Math.ceil(filteredData.length / rowsPerPage);
  const paginatedData = filteredData.slice(
    (currentPage - 1) * rowsPerPage,
    currentPage * rowsPerPage,
  );

  const buildExportFileName = (format: "csv" | "xlsx") => {
    const base = exportFilename.replace(/\.(csv|xlsx)$/i, "");
    return `${base}.${format}`;
  };

  const handleExport = async (format: "csv" | "xlsx") => {
    if (!canExport) {
      toast.error("Connectez-vous pour télécharger les données.");
      return;
    }
    if (filteredData.length === 0) {
      toast.error("Aucune donnée à exporter");
      return;
    }
    if (authorizingExport) return;
    if (authorizeExport) {
      setAuthorizingExport(true);
      try {
        if (!await authorizeExport()) {
          toast.error("Téléchargement non autorisé pour ce périmètre.");
          return;
        }
      } finally {
        setAuthorizingExport(false);
      }
    }

    const headers = columns.map((c) => formatColumnLabel(c.label));

    if (format === "csv") {
      const rows = filteredData.map((row) =>
        columns.map((col) => {
          const value = row[col.key];
          const out = emptyColumns.has(col.key) ? "—" : (value ?? "");
          return typeof out === "string" && out.includes(",") ? `"${out}"` : out;
        }),
      );

      const csv = [headers.join(";"), ...rows.map((r) => r.join(";"))].join("\n");
      const blob = new Blob(["\ufeff" + csv], {
        type: "text/csv;charset=utf-8;",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = buildExportFileName("csv");
      a.click();
      URL.revokeObjectURL(url);
      toast.success("Export CSV téléchargé");
    } else {
      const rows = filteredData.map((row) =>
        Object.fromEntries(
          columns.map((col) => [
            formatColumnLabel(col.label),
            emptyColumns.has(col.key) ? "—" : (row[col.key] ?? ""),
          ]),
        ),
      );
      const sheet = XLSX.utils.json_to_sheet(rows);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, "Données");
      XLSX.writeFile(workbook, buildExportFileName("xlsx"));
      toast.success("Export Excel téléchargé");
    }

    setShowExportModal(false);
  };

  return (
    <div className="flex flex-col h-full min-h-[420px]">
      {/* Header avec recherche et export */}
      <div className="flex items-center justify-between gap-3 p-4 border-b bg-card flex-wrap">
        <div className="flex items-center gap-4">
          <h3 className="font-semibold">
            {title} ({filteredData.length})
          </h3>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              placeholder="Rechercher..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setCurrentPage(1);
              }}
              className="pl-9 w-64"
            />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="hidden lg:inline-flex items-center gap-1 text-xs text-muted-foreground">
            <ArrowLeftRight className="h-3.5 w-3.5" /> Défilement horizontal
          </span>
          <Button
            variant={showGrid ? "secondary" : "outline"}
            size="sm"
            onClick={() => setShowGrid((v) => !v)}
            title="Afficher/masquer la grille du tableau"
          >
            <Grid3x3 className="w-4 h-4 sm:mr-2" />
            <span className="hidden sm:inline">Grille</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (!canExport) {
                toast.error("Connectez-vous pour télécharger les données.");
                return;
              }
              if (filteredData.length === 0) {
                toast.error("Aucune donnée à exporter");
                return;
              }
              setShowExportModal(true);
            }}
            disabled={filteredData.length === 0 || !canExport}
            title={canExport ? "Exporter le tableau" : "Connectez-vous pour télécharger les données"}
          >
            <Download className="w-4 h-4 mr-2" />
            Exporter Excel
          </Button>
        </div>
      </div>

      {/* Tableau */}
      <div
        className="relative flex-1 min-h-0 overflow-x-auto overflow-y-auto overscroll-contain"
        style={{ maxHeight }}
      >
        <Table
          className="table-fixed border-separate border-spacing-0"
          style={{
            width: totalTableWidth,
            minWidth: "100%",
          }}
        >
          <colgroup>
            {columns.map((col) => (
              <col key={col.key} style={{ width: getColumnWidth(col) }} />
            ))}
          </colgroup>

          <TableHeader
            className={cn(
              "relative",
              "backdrop-blur supports-[backdrop-filter]:bg-muted/80",
              headerClassName || "bg-muted/95",
            )}
          >
            <TableRow className={showGrid ? "divide-x" : undefined}>
              {columns.map((col, colIndex) => (
                <TableHead
                  key={col.key}
                  className={cn(
                    cellClass(col, true),

                    stickyHeader && ["sticky", "top-0", "z-30", "bg-muted/95", "backdrop-blur"],

                    stickyFirstColumn && colIndex === 0 && stickyColClass(true, headerClassName),

                    "border-b",
                  )}
                  title={formatColumnLabel(col.label)}
                >
                  {formatColumnLabel(col.label)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>

          <TableBody>
            {paginatedData.length > 0 ? (
              paginatedData.map((row, i) => (
                <TableRow
                  key={i}
                  className={cn(showGrid && "divide-x", "hover:bg-muted/50 even:bg-muted/[0.025]")}
                >
                  {columns.map((col, colIndex) => {
                    const value = row[col.key];
                    const display = col.render
                      ? col.render(value, row)
                      : emptyColumns.has(col.key)
                        ? "—"
                        : (value ?? "-");

                    return (
                      <TableCell
                        key={col.key}
                        className={cn(
                          cellClass(col, false),
                          stickyFirstColumn && colIndex === 0 && stickyColClass(false),
                        )}
                        title={typeof display === "string" ? display : undefined}
                      >
                        {display}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={columns.length} className="p-0">
                  <div className="flex flex-col items-center justify-center min-h-[420px] text-center px-6">
                    {/* ton contenu actuel */}
                  </div>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <Dialog open={showExportModal} onOpenChange={setShowExportModal}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Download className="h-4 w-4 text-primary" />
              Exporter les données
            </DialogTitle>
            <DialogDescription>
              {filteredData.length} ligne{filteredData.length > 1 ? "s" : ""} prête
              {filteredData.length > 1 ? "s" : ""} à être exportée
              {filteredData.length > 1 ? "s" : ""}.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div>
              <p className="text-sm font-medium mb-2">Format du fichier</p>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant={exportFormat === "xlsx" ? "default" : "outline"}
                  onClick={() => setExportFormat("xlsx")}
                  className="justify-start"
                >
                  <FileSpreadsheet className="mr-2 h-4 w-4" />
                  Excel (.xlsx)
                </Button>
                <Button
                  variant={exportFormat === "csv" ? "default" : "outline"}
                  onClick={() => setExportFormat("csv")}
                  className="justify-start"
                >
                  <FileText className="mr-2 h-4 w-4" />
                  CSV (.csv)
                </Button>
              </div>
            </div>

            <div className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
              <p className="font-medium text-foreground">Contenu exporté</p>
              <p className="mt-1">
                Tableau {title} avec les colonnes visibles et les résultats filtrés par votre
                recherche.
              </p>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setShowExportModal(false)}>
              Annuler
            </Button>
            <Button disabled={authorizingExport} onClick={() => handleExport(exportFormat)}>
              <Download className="mr-2 h-4 w-4" />
              {authorizingExport ? "Vérification…" : "Exporter"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Pagination — always visible */}
      <div className="flex items-center justify-between gap-3 p-3 border-t bg-gradient-to-r from-muted/40 via-card to-muted/40 flex-wrap">
        <div className="flex items-center gap-3 flex-wrap">
          <span className="text-sm text-muted-foreground">
            Page <span className="font-semibold text-foreground">{currentPage}</span> sur{" "}
            <span className="font-semibold text-foreground">{Math.max(1, totalPages)}</span>
            <span className="mx-2">·</span>
            <span className="font-semibold text-foreground">{filteredData.length}</span> résultats
          </span>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground hidden sm:inline">Lignes par page</span>
            <Select
              value={String(rowsPerPage)}
              onValueChange={(v) => {
                setRowsPerPage(Number(v));
                setCurrentPage(1);
              }}
            >
              <SelectTrigger className="h-8 w-[72px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent side="top">
                {pageSizeOptions.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCurrentPage(1)}
            disabled={currentPage === 1 || totalPages <= 1}
            title="Première page"
          >
            <ChevronsLeft className="w-4 h-4" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            disabled={currentPage === 1 || totalPages <= 1}
            title="Page précédente"
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <span className="text-sm font-semibold px-3 py-1 rounded-md bg-primary/10 text-primary min-w-[3rem] text-center">
            {currentPage} / {Math.max(1, totalPages)}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            disabled={currentPage >= totalPages || totalPages <= 1}
            title="Page suivante"
          >
            <ChevronRight className="w-4 h-4" />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCurrentPage(totalPages)}
            disabled={currentPage >= totalPages || totalPages <= 1}
            title="Dernière page"
          >
            <ChevronsRight className="w-4 h-4" />
          </Button>
        </div>
      </div>
    </div>
  );
};

export default DataTable;
