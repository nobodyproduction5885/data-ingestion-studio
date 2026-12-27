import { useState, type ReactNode } from "react";
import {
  ArchiveRestore,
  DatabaseZap,
  History,
  Library,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  Shapes,
  X,
} from "lucide-react";
import type { StudioPage } from "../state/useStudio";

const navigation: Array<{ id: StudioPage; label: string; icon: typeof DatabaseZap }> = [
  { id: "import", label: "Import workspace", icon: DatabaseZap },
  { id: "catalog", label: "Catalog", icon: Library },
  { id: "profiles", label: "Profiles", icon: Shapes },
  { id: "batches", label: "Batch history", icon: History },
  { id: "settings", label: "Backup & settings", icon: Settings2 },
];

const pageTitles: Record<StudioPage, { title: string; description: string }> = {
  import: {
    title: "Import workspace",
    description: "Turn LLM output into reviewable candidate data before catalog records change.",
  },
  catalog: {
    title: "Local catalog",
    description: "Inspect the authoritative records currently owned by this workspace.",
  },
  profiles: {
    title: "Infusion profiles",
    description: "App-owned schemas, identity rules, evidence boundaries, and usefulness thresholds.",
  },
  batches: {
    title: "Batch history",
    description: "Audit every applied import and safely undo batches that have not been superseded.",
  },
  settings: { title: "Backup & settings", description: "Export, restore, or reset the local IndexedDB workspace." },
};

interface AppShellProps {
  page: StudioPage;
  setPage: (page: StudioPage) => void;
  revision: number;
  recordCount: number;
  batchCount: number;
  busy: boolean;
  children: ReactNode;
}

export function AppShell({ page, setPage, revision, recordCount, batchCount, busy, children }: AppShellProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const title = pageTitles[page];

  const choose = (next: StudioPage) => {
    setPage(next);
    setMobileOpen(false);
  };

  return (
    <div className={`app-shell${collapsed ? " sidebar-collapsed" : ""}`}>
      <button
        className="mobile-menu-button"
        type="button"
        onClick={() => setMobileOpen(true)}
        aria-label="Open navigation"
      >
        <Menu size={20} />
      </button>
      {mobileOpen && (
        <button
          className="mobile-scrim"
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation"
        />
      )}
      <aside className={`sidebar${mobileOpen ? " mobile-open" : ""}`}>
        <div className="brand-row">
          <div className="brand-mark" aria-hidden="true">
            <ArchiveRestore size={22} />
          </div>
          <div className="brand-copy">
            <strong>Ingestion Studio</strong>
            <span>Local-first · reviewed imports</span>
          </div>
          <button
            className="mobile-close"
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Primary navigation">
          {navigation.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={page === id ? "active" : ""}
              onClick={() => choose(id)}
              title={collapsed ? label : undefined}
            >
              <Icon size={19} strokeWidth={1.8} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="local-state">
            <span className={`local-pulse${busy ? " busy" : ""}`} />
            <div>
              <strong>{busy ? "Working locally" : "Local workspace"}</strong>
              <span>Revision {revision}</span>
            </div>
          </div>
          <button
            className="collapse-button"
            type="button"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
            <span>{collapsed ? "Expand" : "Collapse"}</span>
          </button>
        </div>
      </aside>

      <main className="app-main">
        <header className="topbar">
          <div>
            <h1>{title.title}</h1>
            <p>{title.description}</p>
          </div>
          <div className="workspace-facts" aria-label="Workspace facts">
            <div>
              <strong>{recordCount}</strong>
              <span>records</span>
            </div>
            <div>
              <strong>{batchCount}</strong>
              <span>batches</span>
            </div>
            <div>
              <strong>r{revision}</strong>
              <span>revision</span>
            </div>
          </div>
        </header>
        <div className="page-content">{children}</div>
      </main>
    </div>
  );
}
