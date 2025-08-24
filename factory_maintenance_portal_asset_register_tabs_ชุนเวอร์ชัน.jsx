import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  Plus,
  Wrench,
  Search,
  Filter,
  Download,
  Upload,
  FileSpreadsheet,
  ClipboardList,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Trash2,
  Pencil,
  History,
  Activity,
  Save,
  Printer,
} from "lucide-react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie } from "recharts";

// ────────────────────────────────────────────────────────────────
// Helpers & Types
// ────────────────────────────────────────────────────────────────

const uid = (p = "") => `${p}${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-4)}`;

const LS_KEY = "factory_maint_v4"; // bump version for assets tab

const STATUSES = ["Open", "In Progress", "On Hold", "Pending Parts", "Completed", "Closed"] as const;
const PRIORITIES = ["Low", "Medium", "High", "Critical"] as const;
const ROLES = ["Requester", "Technician", "Supervisor", "Admin"] as const;

type Role = typeof ROLES[number];

type Asset = {
  id: string;
  code: string;
  name: string;
  location?: string;
  criticality?: "Low" | "Medium" | "High" | "Critical";
  supplier?: string;
  department?: string;
  pmFrequencyDays?: number;
  notes?: string;
};

type Ticket = {
  id: string;
  code: string;
  title: string;
  description?: string;
  assetId?: string;
  assetName?: string;
  category?: string;
  priority: typeof PRIORITIES[number];
  status: typeof STATUSES[number];
  requestedBy: string;
  assignee?: string;
  department?: string;
  location?: string;
  createdAt: string;
  updatedAt: string;
  dueAt?: string;
  closedAt?: string;
  expectedFinishAt?: string;
  tags?: string[];
  downtimeStart?: string;
  downtimeEnd?: string;
  cost?: number;
  parts?: { name: string; qty: number; unit?: string; cost?: number }[];
};

type LogEntry = {
  id: string;
  at: string;
  by: string;
  type: "create_ticket" | "update_ticket" | "delete_ticket" | "import" | "export" | "create_asset" | "update_asset" | "delete_asset";
  ticketId?: string;
  assetId?: string;
  summary: string;
  changes?: Record<string, { from?: any; to?: any }>;
};

type Store = {
  me: string;
  role: Role;
  webhook?: { enabled: boolean; endpoint?: string; secret?: string };
  assets: Asset[];
  tickets: Ticket[];
  logs: LogEntry[];
  // ticket ops
  upsertTicket: (t: Partial<Ticket> & { id?: string }) => Ticket;
  removeTicket: (id: string) => void;
  // asset ops
  upsertAsset: (a: Partial<Asset> & { id?: string }) => Asset;
  removeAsset: (id: string) => void;
  // misc
  addLog: (l: LogEntry) => void;
  importAll: (data: Partial<Pick<Store, "assets" | "tickets" | "logs" | "webhook">>) => void;
  reset: () => void;
  setMe: (v: string) => void;
  setRole: (r: Role) => void;
};

// ────────────────────────────────────────────────────────────────
// CSV Helper (pure) + Dev Tests
// ────────────────────────────────────────────────────────────────
function buildCSV(headers: string[], rows: any[][]): string {
  const header = headers.join(",");
  const body = rows
    .map((r) =>
      r
        .map((x) => {
          const cell = String(x ?? "");
          return `"${cell.replaceAll('"', '""')}"`;
        })
        .join(",")
    )
    .join("\n");
  return [header, body].filter(Boolean).join("\n");
}

function runDevTests() {
  const results: { name: string; pass: boolean; detail?: string }[] = [];
  try {
    const h1 = ["a", "b"]; const r1 = [[1, 2], [3, 4]]; const csv1 = buildCSV(h1, r1);
    results.push({ name: "CSV has proper newlines", pass: csv1.split("\n").length === 3 });

    const csv2 = buildCSV(["note"], [["He said \"ok\""]]);
    results.push({ name: "Quotes are escaped as \"\"", pass: csv2.includes('He said ""ok""') });

    const csv3 = buildCSV(["code", "title"], [["WO-1", "test"]]);
    results.push({ name: "CSV non-empty", pass: csv3.length > 0 });

    const j = JSON.stringify({ a: 1, b: [1, 2] });
    JSON.parse(j);
    results.push({ name: "JSON export parsable", pass: true });
  } catch (e: any) {
    results.push({ name: "Unexpected error during tests", pass: false, detail: String(e?.message || e) });
  }
  return results;
}

// ────────────────────────────────────────────────────────────────
// Tiny store with localStorage
// ────────────────────────────────────────────────────────────────
const useTinyStore = (() => {
  let listeners: Function[] = [];
  let state: Store = loadInitial();

  function loadInitial(): Store {
    const saved = localStorage.getItem(LS_KEY);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return {
          me: parsed.me ?? "operator",
          role: parsed.role ?? "Requester",
          webhook: parsed.webhook ?? { enabled: false, endpoint: "", secret: "" },
          assets: parsed.assets ?? [],
          tickets: parsed.tickets ?? [],
          logs: parsed.logs ?? [],
          upsertTicket: upsertTicketImpl,
          removeTicket: removeTicketImpl,
          upsertAsset: upsertAssetImpl,
          removeAsset: removeAssetImpl,
          addLog: (l: LogEntry) => update({ logs: [l, ...state.logs] }),
          importAll: importAllImpl,
          reset: () => update({ assets: [], tickets: [], logs: [] }),
          setMe: (v: string) => update({ me: v }),
          setRole: (r: Role) => update({ role: r }),
        } as Store;
      } catch {}
    }

    // seed
    const seedAssets: Asset[] = [
      { id: uid("as_"), code: "MX-1001", name: "Blender 50L", location: "Line A", criticality: "High", department: "Production", pmFrequencyDays: 30 },
      { id: uid("as_"), code: "CNV-07", name: "Conveyor B7", location: "Packing", criticality: "Medium", department: "Warehouse", pmFrequencyDays: 60 },
    ];
    const now = new Date();
    const seedTickets: Ticket[] = [
      {
        id: uid("tk_"),
        code: `WO-${now.getFullYear()}-0001`,
        title: "เสียงดังผิดปกติที่มอเตอร์",
        description: "มีเสียงครูดเมื่อรอบสูง",
        assetId: seedAssets[1].id,
        assetName: seedAssets[1].name,
        category: "Mechanical",
        priority: "High",
        status: "Open",
        requestedBy: "น้อง",
        assignee: "ช่างเอ",
        department: "Production",
        location: "Packing",
        createdAt: new Date(Date.now() - 1000 * 60 * 60 * 26).toISOString(),
        updatedAt: new Date(Date.now() - 1000 * 60 * 60 * 2).toISOString(),
        tags: ["urgent"],
      },
    ];

    const seed: Store = {
      me: "operator",
      role: "Requester",
      webhook: { enabled: false, endpoint: "", secret: "" },
      assets: seedAssets,
      tickets: seedTickets,
      logs: [
        { id: uid("lg_"), at: new Date().toISOString(), by: "system", type: "import", summary: "Initial dataset seeded" },
      ],
      upsertTicket: upsertTicketImpl,
      removeTicket: removeTicketImpl,
      upsertAsset: upsertAssetImpl,
      removeAsset: removeAssetImpl,
      addLog: (l: LogEntry) => update({ logs: [l, ...state.logs] }),
      importAll: importAllImpl,
      reset: () => update({ assets: [], tickets: [], logs: [] }),
      setMe: (v: string) => update({ me: v }),
      setRole: (r: Role) => update({ role: r }),
    };
    return seed;
  }

  function persist(s: Store) {
    localStorage.setItem(LS_KEY, JSON.stringify({ me: s.me, role: s.role, webhook: s.webhook, assets: s.assets, tickets: s.tickets, logs: s.logs }));
  }
  function update(partial: Partial<Store>) {
    state = { ...state, ...partial };
    persist(state);
    listeners.forEach((l) => l(state));
  }
  function subscribe(cb: (s: Store) => void) {
    listeners.push(cb);
    return () => (listeners = listeners.filter((l) => l !== cb));
  }
  function useStoreSelector<T>(selector: (s: Store) => T): [T, (p: Partial<Store>) => void] {
    const [slice, setSlice] = useState(selector(state));
    useEffect(() => subscribe((s) => setSlice(selector(s))), [selector]);
    return [slice, update];
  }

  function generateWorkOrderCode() {
    const today = new Date();
    const y = today.getFullYear();
    const sameDay = state.tickets.filter((t) => new Date(t.createdAt).toDateString() === today.toDateString()).length + 1;
    return `WO-${y}-${String(sameDay).padStart(4, "0")}`;
  }

  function importAllImpl(data: Partial<Pick<Store, "assets" | "tickets" | "logs" | "webhook">>) {
    update({
      assets: data.assets ?? state.assets,
      tickets: data.tickets ?? state.tickets,
      logs: data.logs ?? state.logs,
      webhook: data.webhook ?? state.webhook,
    });
  }

  function upsertTicketImpl(t: Partial<Ticket> & { id?: string }): Ticket {
    const id = t.id ?? uid("tk_");
    const existing = state.tickets.find((x) => x.id === id);
    const now = new Date().toISOString();
    const code = existing?.code ?? t.code ?? generateWorkOrderCode();

    const merged: Ticket = {
      id,
      code,
      title: t.title ?? existing?.title ?? "Untitled",
      description: t.description ?? existing?.description,
      assetId: t.assetId ?? existing?.assetId,
      assetName: t.assetName ?? existing?.assetName,
      category: t.category ?? existing?.category,
      priority: (t.priority ?? existing?.priority ?? "Medium") as Ticket["priority"],
      status: (t.status ?? existing?.status ?? "Open") as Ticket["status"],
      requestedBy: t.requestedBy ?? existing?.requestedBy ?? state.me,
      assignee: t.assignee ?? existing?.assignee,
      department: t.department ?? existing?.department,
      location: t.location ?? existing?.location,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      dueAt: t.dueAt ?? existing?.dueAt,
      expectedFinishAt: t.expectedFinishAt ?? existing?.expectedFinishAt,
      closedAt: t.closedAt ?? existing?.closedAt,
      tags: t.tags ?? existing?.tags ?? [],
      downtimeStart: t.downtimeStart ?? existing?.downtimeStart,
      downtimeEnd: t.downtimeEnd ?? existing?.downtimeEnd,
      cost: t.cost ?? existing?.cost,
      parts: t.parts ?? existing?.parts ?? [],
    };

    const changes: LogEntry["changes"] = existing ? diff(existing, merged) : undefined;
    const list = existing ? state.tickets.map((x) => (x.id === id ? merged : x)) : [merged, ...state.tickets];
    update({ tickets: list, logs: [{ id: uid("lg_"), at: now, by: state.me, type: existing ? "update_ticket" : "create_ticket", ticketId: id, summary: (existing ? `Updated #${code}` : `Created #${code}`), changes }, ...state.logs] });

    // webhook (best-effort)
    if (state.webhook?.enabled && state.webhook.endpoint) {
      try { fetch(state.webhook.endpoint, { method: "POST", headers: { "Content-Type": "application/json", "X-Secret": state.webhook.secret || "" }, body: JSON.stringify({ event: "ticket_upsert", ticket: merged }) }); } catch {}
    }
    return merged;
  }

  function removeTicketImpl(id: string) {
    const existing = state.tickets.find((x) => x.id === id);
    update({ tickets: state.tickets.filter((x) => x.id !== id), logs: existing ? [{ id: uid("lg_"), at: new Date().toISOString(), by: state.me, type: "delete_ticket", ticketId: id, summary: `Deleted #${existing.code}`, changes: { deleted: { from: existing, to: undefined } } }, ...state.logs] : state.logs });
    if (existing && state.webhook?.enabled && state.webhook.endpoint) {
      try { fetch(state.webhook.endpoint, { method: "POST", headers: { "Content-Type": "application/json", "X-Secret": state.webhook.secret || "" }, body: JSON.stringify({ event: "ticket_delete", ticket: existing }) }); } catch {}
    }
  }

  function upsertAssetImpl(a: Partial<Asset> & { id?: string }): Asset {
    const id = a.id ?? uid("as_");
    const existing = state.assets.find((x) => x.id === id);
    const merged: Asset = {
      id,
      code: a.code ?? existing?.code ?? "",
      name: a.name ?? existing?.name ?? "",
      location: a.location ?? existing?.location,
      department: a.department ?? existing?.department,
      criticality: (a.criticality ?? existing?.criticality ?? "Medium") as Asset["criticality"],
      supplier: a.supplier ?? existing?.supplier,
      pmFrequencyDays: a.pmFrequencyDays ?? existing?.pmFrequencyDays ?? 30,
      notes: a.notes ?? existing?.notes,
    };
    const changes: LogEntry["changes"] = existing ? diff(existing, merged) : undefined;
    const list = existing ? state.assets.map((x) => (x.id === id ? merged : x)) : [merged, ...state.assets];
    update({ assets: list, logs: [{ id: uid("lg_"), at: new Date().toISOString(), by: state.me, type: existing ? "update_asset" : "create_asset", assetId: id, summary: (existing ? `Updated asset ${merged.code}` : `Created asset ${merged.code}`), changes }, ...state.logs] });
    return merged;
  }

  function removeAssetImpl(id: string) {
    const existing = state.assets.find((x) => x.id === id);
    update({ assets: state.assets.filter((x) => x.id !== id), logs: existing ? [{ id: uid("lg_"), at: new Date().toISOString(), by: state.me, type: "delete_asset", assetId: id, summary: `Deleted asset ${existing.code}`, changes: { deleted: { from: existing, to: undefined } } }, ...state.logs] : state.logs });
  }

  function diff(a: any, b: any) {
    const out: Record<string, { from?: any; to?: any }> = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out[k] = { from: a[k], to: b[k] };
    }
    return out;
  }

  return { useStoreSelector, generateWorkOrderCode };
})();

// ────────────────────────────────────────────────────────────────
// Small UI bits
// ────────────────────────────────────────────────────────────────
function Pill({ children, tone = "slate" }: { children: React.ReactNode; tone?: string }) {
  return <span className={`px-2 py-0.5 rounded-full text-xs bg-${tone}-100 text-${tone}-700 whitespace-nowrap`}>{children}</span>;
}
function Button({ icon: Icon, children, className = "", onClick, type = "button", disabled = false }: any) {
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={`inline-flex items-center gap-2 px-3 py-2 rounded-2xl shadow-sm border hover:shadow-md transition disabled:opacity-50 disabled:cursor-not-allowed ${className}`}>
      {Icon ? <Icon size={16} /> : null}
      <span className="text-sm font-medium">{children}</span>
    </button>
  );
}
function Stat({ icon: Icon, label, value, sub }: any) {
  return (
    <div className="p-4 rounded-2xl bg-white shadow-sm border flex items-center gap-3">
      <div className="p-2 rounded-xl bg-slate-100"><Icon size={20} /></div>
      <div>
        <div className="text-xs text-slate-500">{label}</div>
        <div className="text-xl font-semibold">{value}</div>
        {sub ? <div className="text-xs text-slate-400">{sub}</div> : null}
      </div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────
// Forms
// ────────────────────────────────────────────────────────────────
function TicketForm({ initial, onSave, onCancel }: { initial?: Partial<Ticket>; onSave: (t: Partial<Ticket>) => void; onCancel: () => void }) {
  const [form, setForm] = useState<Partial<Ticket>>({ title: "", description: "", priority: "Medium", status: "Open", requestedBy: "", assignee: "", category: "", location: "", department: "", ...initial });
  useEffect(() => setForm((f) => ({ ...f, ...initial })), [initial]);
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <div className="col-span-1 md:col-span-2"><label className="text-xs">หัวข้อ</label><input value={form.title||""} onChange={(e)=>setForm({ ...form, title:e.target.value })} className="w-full border rounded-xl px-3 py-2" placeholder="เช่น สายพานหลุด / น้ำรั่ว / เสียงดัง" /></div>
      <div><label className="text-xs">เครื่อง/อุปกรณ์</label><input value={form.assetName||""} onChange={(e)=>setForm({ ...form, assetName:e.target.value })} className="w-full border rounded-xl px-3 py-2" placeholder="Conveyor B7" /></div>
      <div><label className="text-xs">หมวดงาน</label><input value={form.category||""} onChange={(e)=>setForm({ ...form, category:e.target.value })} className="w-full border rounded-xl px-3 py-2" placeholder="Electrical / Mechanical / Utility" /></div>
      <div><label className="text-xs">ความสำคัญ</label><select value={form.priority} onChange={(e)=>setForm({ ...form, priority:e.target.value as any })} className="w-full border rounded-xl px-3 py-2">{PRIORITIES.map(p=> <option key={p} value={p}>{p}</option>)}</select></div>
      <div><label className="text-xs">สถานะ</label><select value={form.status} onChange={(e)=>setForm({ ...form, status:e.target.value as any })} className="w-full border rounded-xl px-3 py-2">{STATUSES.map(s=> <option key={s} value={s}>{s}</option>)}</select></div>
      <div><label className="text-xs">ผู้ร้องขอ</label><input value={form.requestedBy||""} onChange={(e)=>setForm({ ...form, requestedBy:e.target.value })} className="w-full border rounded-xl px-3 py-2" placeholder="ชื่อผู้แจ้ง" /></div>
      <div><label className="text-xs">ช่างผู้รับผิดชอบ</label><input value={form.assignee||""} onChange={(e)=>setForm({ ...form, assignee:e.target.value })} className="w-full border rounded-xl px-3 py-2" placeholder="ชื่อช่าง" /></div>
      <div><label className="text-xs">สถานที่/ไลน์การผลิต</label><input value={form.location||""} onChange={(e)=>setForm({ ...form, location:e.target.value })} className="w-full border rounded-xl px-3 py-2" placeholder="Line A / ห้องเย็น / บรรจุภัณฑ์" /></div>
      <div><label className="text-xs">แผนก</label><input value={form.department||""} onChange={(e)=>setForm({ ...form, department:e.target.value })} className="w-full border rounded-xl px-3 py-2" placeholder="Production / QA / Warehouse" /></div>
      <div className="col-span-1 md:col-span-2"><label className="text-xs">รายละเอียด</label><textarea value={form.description||""} onChange={(e)=>setForm({ ...form, description:e.target.value })} className="w-full border rounded-xl px-3 py-2" rows={3} placeholder="เล่าอาการ ปัจจัยเริ่มต้น เกิดซ้ำไหม ฯลฯ" /></div>
      <div className="col-span-1 md:col-span-2 flex gap-2 justify-end"><Button className="bg-slate-900 text-white" icon={Save} onClick={()=>onSave(form)}>บันทึกใบงาน</Button><Button onClick={onCancel}>ยกเลิก</Button></div>
    </div>
  );
}

function AssetForm({ initial, onSave, onCancel }: { initial?: Partial<Asset>; onSave: (a: Partial<Asset>) => void; onCancel: () => void }) {
  const [form, setForm] = useState<Partial<Asset>>({ code: "", name: "", criticality: "Medium", ...initial });
  useEffect(() => setForm((f) => ({ ...f, ...initial })), [initial]);
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <div><label className="text-xs">รหัสเครื่อง</label><input className="w-full border rounded-xl px-3 py-2" value={form.code||""} onChange={(e)=>setForm({ ...form, code:e.target.value })} placeholder="CNV-07" /></div>
      <div><label className="text-xs">ชื่อเครื่อง</label><input className="w-full border rounded-xl px-3 py-2" value={form.name||""} onChange={(e)=>setForm({ ...form, name:e.target.value })} placeholder="Conveyor B7" /></div>
      <div><label className="text-xs">ที่ตั้ง</label><input className="w-full border rounded-xl px-3 py-2" value={form.location||""} onChange={(e)=>setForm({ ...form, location:e.target.value })} placeholder="Packing" /></div>
      <div><label className="text-xs">แผนก</label><input className="w-full border rounded-xl px-3 py-2" value={form.department||""} onChange={(e)=>setForm({ ...form, department:e.target.value })} placeholder="Production" /></div>
      <div><label className="text-xs">ความสำคัญเครื่อง</label><select className="w-full border rounded-xl px-3 py-2" value={form.criticality||"Medium"} onChange={(e)=>setForm({ ...form, criticality:e.target.value as any })}><option>Low</option><option>Medium</option><option>High</option><option>Critical</option></select></div>
      <div className="md:col-span-2"><label className="text-xs">บันทึกเพิ่มเติม</label><input className="w-full border rounded-xl px-3 py-2" value={form.notes||""} onChange={(e)=>setForm({ ...form, notes:e.target.value })} placeholder="" /></div>
      <div className="md:col-span-2 flex justify-end gap-2"><Button className="bg-slate-900 text-white" icon={Save} onClick={()=>onSave(form)}>บันทึกเครื่องจักร</Button><Button onClick={onCancel}>ยกเลิก</Button></div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────
// Main App with Tabs (Tickets / Assets)
// ────────────────────────────────────────────────────────────────
export default function App() {
  const [{ me, role, webhook, tickets, logs, assets }, update] = useTinyStore.useStoreSelector((s: any) => ({ me: s.me, role: s.role, webhook: s.webhook, tickets: s.tickets, logs: s.logs, assets: s.assets }));
  const [activeTab, setActiveTab] = useState<"tickets" | "assets">("tickets");
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState<string | "">("");
  const [priorityFilter, setPriorityFilter] = useState<string | "">("");
  const [assigneeFilter, setAssigneeFilter] = useState<string | "">("");
  const [editing, setEditing] = useState<Ticket | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Ticket | null>(null);

  const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
  const [showAssetForm, setShowAssetForm] = useState(false);
  const [confirmDeleteAsset, setConfirmDeleteAsset] = useState<Asset | null>(null);

  const fileRef = useRef<HTMLInputElement | null>(null);

  const perms = useMemo(() => {
    const canCreate = role !== "Requester";
    const canEdit = role !== "Requester";
    const canDelete = role === "Supervisor" || role === "Admin";
    return { canCreate, canEdit, canDelete };
  }, [role]);

  const filtered = useMemo(() => {
    return tickets.filter((t) => {
      const matchQ = q ? [t.code,t.title,t.description,t.assetName,t.category,t.requestedBy,t.assignee,t.location,t.department,...(t.tags||[])].filter(Boolean).join(" ").toLowerCase().includes(q.toLowerCase()) : true;
      const matchS = statusFilter ? t.status === statusFilter : true;
      const matchP = priorityFilter ? t.priority === priorityFilter : true;
      const matchA = assigneeFilter ? (t.assignee||"") === assigneeFilter : true;
      return matchQ && matchS && matchP && matchA;
    });
  }, [tickets, q, statusFilter, priorityFilter, assigneeFilter]);

  const stats = useMemo(() => {
    const open = tickets.filter((t) => ["Open","In Progress","On Hold","Pending Parts"].includes(t.status)).length;
    const overdue = tickets.filter((t) => t.dueAt && new Date(t.dueAt).getTime() < Date.now() && !["Closed","Completed"].includes(t.status)).length;
    const completed = tickets.filter((t) => ["Completed","Closed"].includes(t.status)).length;
    const closed = tickets.filter((t) => t.closedAt);
    const mttr = closed.length ? Math.round(closed.reduce((sum, t) => sum + (new Date(t.closedAt!).getTime() - new Date(t.createdAt).getTime()), 0) / closed.length / (1000*60)) : 0;
    return { open, overdue, completed, mttr };
  }, [tickets]);

  const seriesByDay = useMemo(() => {
    const days = Array.from({ length: 14 }).map((_, i) => {
      const d = new Date(); d.setDate(d.getDate() - (13 - i));
      const key = d.toISOString().slice(0, 10);
      const created = tickets.filter((t) => t.createdAt.slice(0, 10) === key).length;
      const closed = tickets.filter((t) => (t.closedAt||"").slice(0, 10) === key).length;
      return { day: key.slice(5), created, closed };
    });
    return days;
  }, [tickets]);

  const assignees = useMemo(() => Array.from(new Set(tickets.map((t) => t.assignee).filter(Boolean))) as string[], [tickets]);
  const devResults = useMemo(() => runDevTests(), []);

  const [{ upsertTicket, removeTicket, upsertAsset, removeAsset, addLog, importAll, setMe, setRole }] = useTinyStore.useStoreSelector((s: any) => ({
    upsertTicket: s.upsertTicket,
    removeTicket: s.removeTicket,
    upsertAsset: s.upsertAsset,
    removeAsset: s.removeAsset,
    addLog: s.addLog,
    importAll: s.importAll,
    setMe: s.setMe,
    setRole: s.setRole,
  }));

  function handleSaveTicket(form: Partial<Ticket>) {
    if (!editing && !perms.canCreate) return alert("สิทธิ์ไม่พอ: สร้างใบงานไม่ได้");
    if (editing && !perms.canEdit) return alert("สิทธิ์ไม่พอ: แก้ไขใบงานไม่ได้");
    const saved = upsertTicket(editing ? { ...form, id: editing.id } : form);
    if ((saved.status === "Completed" || saved.status === "Closed") && !saved.closedAt) upsertTicket({ id: saved.id, closedAt: new Date().toISOString() });
    setShowForm(false); setEditing(null);
  }

  function handleSaveAsset(form: Partial<Asset>) {
    if (!editingAsset && !perms.canCreate) return alert("สิทธิ์ไม่พอ: สร้าง Asset ไม่ได้");
    if (editingAsset && !perms.canEdit) return alert("สิทธิ์ไม่พอ: แก้ไข Asset ไม่ได้");
    upsertAsset(editingAsset ? { ...form, id: editingAsset.id } : form);
    setShowAssetForm(false); setEditingAsset(null);
  }

  function exportJSON() {
    const blob = new Blob([localStorage.getItem(LS_KEY) || "{}"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `maintenance_export_${new Date().toISOString().slice(0,10)}.json`; a.click();
    addLog({ id: uid("lg_"), at: new Date().toISOString(), by: me, type: "export", summary: "Export JSON" });
  }
  function exportTicketsCSV() {
    const headers = ["code","title","assetName","category","priority","status","requestedBy","assignee","department","location","createdAt","updatedAt","dueAt","closedAt"];
    const rows = tickets.map(t => headers.map(h => (t as any)[h] ?? ""));
    const csv = buildCSV(headers, rows);
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `tickets_${new Date().toISOString().slice(0,10)}.csv`; a.click();
  }
  function exportAssetsCSV() {
    const headers = ["code","name","location","department","criticality","pmFrequencyDays","notes"];
    const rows = assets.map(a => headers.map(h => (a as any)[h] ?? ""));
    const csv = buildCSV(headers, rows);
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `assets_${new Date().toISOString().slice(0,10)}.csv`; a.click();
  }
  function importJSONFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => { try { const obj = JSON.parse(String(reader.result)); importAll(obj); addLog({ id: uid("lg_"), at: new Date().toISOString(), by: me, type: "import", summary: `Imported from ${file.name}` }); } catch { alert("ไฟล์ไม่ถูกต้อง"); } };
    reader.readAsText(file);
  }

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Top Bar */}
      <header className="sticky top-0 z-40 bg-white/80 backdrop-blur border-b">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Wrench />
            <div className="font-semibold">Factory Maintenance Portal</div>
            <span className="text-xs px-2 py-1 rounded-full bg-slate-100">Advanced Logs</span>
          </div>
          <div className="flex items-center gap-2">
            <input value={me} onChange={(e)=>update({ me: e.target.value })} className="px-2 py-1 text-sm border rounded-xl" placeholder="ชื่อผู้ใช้งาน (actor)" title="ชื่อผู้ทำรายการ จะถูกบันทึกใน Log ทุกครั้ง" />
            <select value={role} onChange={(e)=>update({ role: e.target.value as Role })} className="px-2 py-1 text-sm border rounded-xl" title="บทบาทเพื่อกำหนดสิทธิ์">{ROLES.map(r=> <option key={r} value={r}>{r}</option>)}</select>
            <div className="hidden md:flex items-center">
              <Button icon={Printer} onClick={()=>window.print()}>พิมพ์</Button>
              <Button icon={Upload} onClick={()=>document.getElementById('fileImport')?.click()}>นำเข้า</Button>
              <input id="fileImport" type="file" accept="application/json" hidden onChange={(e)=> e.target.files && importJSONFile(e.target.files[0])} />
              <Button icon={FileSpreadsheet} onClick={activeTab==='tickets'?exportTicketsCSV:exportAssetsCSV}>ส่งออก CSV</Button>
              <Button icon={Download} onClick={exportJSON} className="bg-slate-900 text-white">สำรองข้อมูล</Button>
            </div>
          </div>
        </div>
        {/* Tabs */}
        <div className="max-w-7xl mx-auto px-4 pb-3">
          <div className="inline-flex rounded-2xl border bg-white overflow-hidden">
            <button className={`px-4 py-2 text-sm ${activeTab==='tickets'?'bg-slate-900 text-white':'hover:bg-slate-50'}`} onClick={()=>setActiveTab('tickets')}>Tickets</button>
            <button className={`px-4 py-2 text-sm ${activeTab==='assets'?'bg-slate-900 text-white':'hover:bg-slate-50'}`} onClick={()=>setActiveTab('assets')}>Assets</button>
          </div>
        </div>
      </header>

      {activeTab === 'tickets' ? (
        <TicketsPanel
          tickets={tickets}
          logs={logs}
          webhook={webhook}
          q={q}
          setQ={setQ}
          statusFilter={statusFilter}
          setStatusFilter={setStatusFilter}
          priorityFilter={priorityFilter}
          setPriorityFilter={setPriorityFilter}
          assigneeFilter={assigneeFilter}
          setAssigneeFilter={setAssigneeFilter}
          assignees={assignees}
          stats={stats}
          seriesByDay={seriesByDay}
          devResults={devResults}
          perms={perms}
          onNew={()=>{ setEditing(null); setShowForm(true); }}
          onEdit={(t)=>{ setEditing(t); setShowForm(true); }}
          onDelete={(t)=> setConfirmDelete(t)}
          onImportClick={()=>document.getElementById('fileImport')?.click()}
        />
      ) : (
        <AssetsPanel
          assets={assets}
          perms={perms}
          onNew={()=>{ setEditingAsset(null); setShowAssetForm(true); }}
          onEdit={(a)=>{ setEditingAsset(a); setShowAssetForm(true); }}
          onDelete={(a)=> setConfirmDeleteAsset(a)}
        />
      )}

      {/* Ticket Form */}
      {showForm ? (
        <Modal onClose={()=>setShowForm(false)}>
          <div className="flex items-center justify-between mb-3"><div className="text-lg font-semibold flex items-center gap-2"><Wrench size={18}/> {editing ? `แก้ไข ${editing.code}` : 'สร้างใบงานใหม่'}</div><button className="text-slate-500" onClick={()=>setShowForm(false)}>✕</button></div>
          <TicketForm initial={editing || { requestedBy: me, priority: 'Medium', status: 'Open' }} onSave={handleSaveTicket} onCancel={()=>setShowForm(false)} />
        </Modal>
      ) : null}

      {/* Asset Form */}
      {showAssetForm ? (
        <Modal onClose={()=>setShowAssetForm(false)}>
          <div className="flex items-center justify-between mb-3"><div className="text-lg font-semibold">{editingAsset ? `แก้ไข ${editingAsset.code}` : 'เพิ่มเครื่องจักรใหม่'}</div><button className="text-slate-500" onClick={()=>setShowAssetForm(false)}>✕</button></div>
          <AssetForm initial={editingAsset || { criticality: 'Medium' }} onSave={handleSaveAsset} onCancel={()=>setShowAssetForm(false)} />
        </Modal>
      ) : null}

      {/* Confirm Ticket Delete */}
      {confirmDelete ? (
        <Confirm title={`ลบใบงาน ${confirmDelete.code}?`} message="การลบนี้จะถูกบันทึกลงใน Log และไม่สามารถกู้คืนได้" onCancel={()=>setConfirmDelete(null)} onConfirm={()=>{ if(!perms.canDelete){ alert('สิทธิ์ไม่พอ: ลบใบงานไม่ได้'); return; } removeTicket(confirmDelete.id); setConfirmDelete(null); }} />
      ) : null}

      {/* Confirm Asset Delete */}
      {confirmDeleteAsset ? (
        <Confirm title={`ลบเครื่องจักร ${confirmDeleteAsset.code}?`} message="การลบนี้จะถูกบันทึกลงใน Log และไม่สามารถกู้คืนได้" onCancel={()=>setConfirmDeleteAsset(null)} onConfirm={()=>{ if(!perms.canDelete){ alert('สิทธิ์ไม่พอ: ลบ Asset ไม่ได้'); return; } removeAsset(confirmDeleteAsset.id); setConfirmDeleteAsset(null); }} />
      ) : null}

      <style>{`
        @media print { header, .no-print { display:none !important } main { padding:0 !important } table { font-size:11px } }
      `}</style>
    </div>
  );
}

function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex justify-center items-end md:items-center p-4" onClick={onClose}>
      <div className="bg-white rounded-t-2xl md:rounded-2xl w-full max-w-3xl p-5 shadow-xl" onClick={(e)=>e.stopPropagation()}>{children}</div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────
// Panels
// ────────────────────────────────────────────────────────────────
function TicketsPanel(props: any) {
  const { q, setQ, statusFilter, setStatusFilter, priorityFilter, setPriorityFilter, assigneeFilter, setAssigneeFilter, assignees, stats, seriesByDay, devResults, perms, tickets, logs, webhook, onNew, onEdit, onDelete } = props;
  return (
    <main className="max-w-7xl mx-auto px-4 py-6 grid grid-cols-1 lg:grid-cols-4 gap-6">
      {/* Left Filters */}
      <aside className="lg:col-span-1 space-y-4">
        <div className="p-4 bg-white rounded-2xl shadow-sm border space-y-3">
          <div className="text-sm font-semibold flex items-center gap-2"><Filter size={16}/> ตัวกรอง</div>
          <div className="relative"><Search className="absolute left-2 top-2.5" size={16}/><input className="pl-7 w-full border rounded-xl px-3 py-2" placeholder="ค้นหา... (โค้ด/หัวข้อ/เครื่อง/อาการ/ช่าง)" value={q} onChange={(e)=>setQ(e.target.value)} /></div>
          <div><label className="text-xs">สถานะ</label><select className="w-full border rounded-xl px-3 py-2" value={statusFilter} onChange={(e)=>setStatusFilter(e.target.value)}><option value="">ทั้งหมด</option>{STATUSES.map((s)=> <option key={s} value={s}>{s}</option>)}</select></div>
          <div><label className="text-xs">ความสำคัญ</label><select className="w-full border rounded-xl px-3 py-2" value={priorityFilter} onChange={(e)=>setPriorityFilter(e.target.value)}><option value="">ทั้งหมด</option>{PRIORITIES.map((p)=> <option key={p} value={p}>{p}</option>)}</select></div>
          <div><label className="text-xs">ช่างผู้รับผิดชอบ</label><select className="w-full border rounded-xl px-3 py-2" value={assigneeFilter} onChange={(e)=>setAssigneeFilter(e.target.value)}><option value="">ทั้งหมด</option>{assignees.map((a: string)=> <option key={a} value={a}>{a}</option>)}</select></div>
          <div className="pt-1 flex gap-2"><Button className="bg-slate-900 text-white flex-1" icon={Plus} onClick={onNew} disabled={!perms.canCreate}>สร้างใบงาน</Button></div>
        </div>

        <div className="p-4 bg-white rounded-2xl shadow-sm border space-y-3">
          <div className="text-sm font-semibold flex items-center gap-2"><Activity size={16}/>บันทึกกิจกรรมล่าสุด</div>
          <div className="text-[11px] p-2 rounded-xl bg-slate-50 border">
            <div className="font-medium mb-1">Integrations (Webhook)</div>
            <div className="flex items-center gap-2"><input type="checkbox" checked={!!webhook?.enabled} onChange={(e)=> props.setWebhook?.(e.target.checked)} /><span>เปิดใช้</span></div>
            <div className="text-slate-500 mt-1">ระบบจะ POST ticket/log แบบ JSON ทุกครั้งที่มีการสร้าง, แก้ไข, หรือลบใบงาน</div>
          </div>
          <div className="space-y-2 max-h-[320px] overflow-auto pr-1">
            {logs.slice(0,10).map((l:any)=> (
              <div key={l.id} className="text-xs border rounded-xl p-2">
                <div className="flex items-center justify-between"><div className="font-medium">{l.summary}</div><div className="text-slate-400">{new Date(l.at).toLocaleString()}</div></div>
                {l.ticketId ? <div className="text-slate-600">ใบงาน: {l.ticketId}</div> : null}
              </div>
            ))}
          </div>
          <div className="text-xs p-2 rounded-xl bg-slate-50 border">
            <div className="font-medium mb-1">Developer tests</div>
            <ul className="space-y-1">{devResults.map((r:any,i:number)=> (<li key={i} className={`flex items-center justify-between ${r.pass?'text-emerald-600':'text-red-600'}`}><span>• {r.name}</span><span>{r.pass?'PASS':'FAIL'}</span></li>))}</ul>
          </div>
        </div>
      </aside>

      <section className="lg:col-span-3 space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Stat icon={ClipboardList} label="งานค้าง" value={stats.open} />
          <Stat icon={AlertTriangle} label="เลยกำหนด" value={stats.overdue} />
          <Stat icon={CheckCircle2} label="ปิดงานเดือนนี้" value={stats.completed} />
          <Stat icon={Clock} label="MTTR (นาที)" value={stats.mttr} />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="bg-white rounded-2xl shadow-sm border p-3">
            <div className="text-sm font-semibold mb-2">แนวโน้มเปิด/ปิดงาน (14 วัน)</div>
            <div className="h-48"><ResponsiveContainer width="100%" height="100%"><LineChart data={props.seriesByDay}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="day" /><YAxis allowDecimals={false} /><Tooltip /><Line type="monotone" dataKey="created" /><Line type="monotone" dataKey="closed" /></LineChart></ResponsiveContainer></div>
          </div>
          <div className="bg-white rounded-2xl shadow-sm border p-3">
            <div className="text-sm font-semibold mb-2">สัดส่วนตามความสำคัญ</div>
            <div className="h-48"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie dataKey="value" data={PRIORITIES.map(p => ({ name:p, value: props.tickets.filter((t:any)=>t.priority===p).length }))} outerRadius={80} label /></PieChart></ResponsiveContainer></div>
          </div>
        </div>
        <div className="bg-white rounded-2xl shadow-sm border overflow-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50"><tr><th className="text-left px-3 py-2">รหัส</th><th className="text-left px-3 py-2">หัวข้อ</th><th className="text-left px-3 py-2">เครื่อง</th><th className="text-left px-3 py-2">แผนก</th><th className="text-left px-3 py-2">สำคัญ</th><th className="text-left px-3 py-2">สถานะ</th><th className="text-left px-3 py-2">ช่าง</th><th className="text-left px-3 py-2">อัปเดตเมื่อ</th><th className="text-left px-3 py-2"></th></tr></thead>
            <tbody>
              {props.tickets.filter((t:any)=> props.tickets.includes(t)).map((t:any)=> (
                <tr key={t.id} className="border-t">
                  <td className="px-3 py-2 font-mono">{t.code}</td>
                  <td className="px-3 py-2"><div className="font-medium">{t.title}</div><div className="text-slate-500 text-xs line-clamp-1">{t.description}</div></td>
                  <td className="px-3 py-2">{t.assetName}</td>
                  <td className="px-3 py-2">{t.department}</td>
                  <td className="px-3 py-2"><Pill tone={t.priority==='Critical'?'red':t.priority==='High'?'orange':t.priority==='Medium'?'yellow':'slate'}>{t.priority}</Pill></td>
                  <td className="px-3 py-2">{t.status}</td>
                  <td className="px-3 py-2">{t.assignee}</td>
                  <td className="px-3 py-2">{new Date(t.updatedAt).toLocaleString()}</td>
                  <td className="px-3 py-2"><div className="flex gap-1"><Button className="px-2 py-1" icon={Pencil} onClick={()=>props.onEdit(t)} disabled={!perms.canEdit}>แก้ไข</Button><Button className="px-2 py-1" icon={History} onClick={()=>alert('เปิดดู Log รายใบงานได้จากคอลัมน์ซ้าย — รายละเอียด diff อยู่ในบันทึกกิจกรรมล่าสุด')}>Log</Button><Button className="px-2 py-1" icon={Trash2} onClick={()=>props.onDelete(t)} disabled={!perms.canDelete}>ลบ</Button></div></td>
                </tr>
              ))}
            </tbody>
          </table>
          {props.tickets.length===0 ? <div className="p-6 text-center text-slate-500">ไม่พบรายการ</div> : null}
        </div>
      </section>
    </main>
  );
}

function AssetsPanel({ assets, perms, onNew, onEdit, onDelete }: any) {
  const [q, setQ] = useState("");
  const filtered = (assets as Asset[]).filter((a) => q ? [a.code,a.name,a.location,a.department,a.criticality,a.notes].filter(Boolean).join(" ").toLowerCase().includes(q.toLowerCase()) : true);
  return (
    <main className="max-w-7xl mx-auto px-4 py-6 grid grid-cols-1 lg:grid-cols-4 gap-6">
      <aside className="lg:col-span-1 space-y-4">
        <div className="p-4 bg-white rounded-2xl shadow-sm border space-y-3">
          <div className="text-sm font-semibold flex items-center gap-2"><Filter size={16}/> ตัวกรอง</div>
          <div className="relative"><Search className="absolute left-2 top-2.5" size={16}/><input className="pl-7 w-full border rounded-xl px-3 py-2" placeholder="ค้นหา... (Code/Name/Location)" value={q} onChange={(e)=>setQ(e.target.value)} /></div>
          <div className="pt-1 flex gap-2"><Button className="bg-slate-900 text-white flex-1" icon={Plus} onClick={onNew} disabled={!perms.canCreate}>เพิ่มเครื่องจักร</Button></div>
          <div className="text-xs p-2 rounded-xl bg-slate-50 border">
            <div className="font-medium mb-1">Tips</div>
            <div>ใช้ CSV Export (Assets) ที่มุมขวาบนเพื่อนำออกไป Excel/OneDrive</div>
          </div>
        </div>
      </aside>
      <section className="lg:col-span-3 space-y-6">
        <div className="bg-white rounded-2xl shadow-sm border overflow-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50"><tr><th className="text-left px-3 py-2">Code</th><th className="text-left px-3 py-2">Name</th><th className="text-left px-3 py-2">Location</th><th className="text-left px-3 py-2">Department</th><th className="text-left px-3 py-2">Criticality</th><th className="text-left px-3 py-2">Notes</th><th className="text-left px-3 py-2"></th></tr></thead>
            <tbody>
              {filtered.map((a: Asset) => (
                <tr key={a.id} className="border-t">
                  <td className="px-3 py-2 font-mono">{a.code}</td>
                  <td className="px-3 py-2">{a.name}</td>
                  <td className="px-3 py-2">{a.location}</td>
                  <td className="px-3 py-2">{a.department}</td>
                  <td className="px-3 py-2">{a.criticality}</td>
                  <td className="px-3 py-2 truncate max-w-[240px]">{a.notes}</td>
                  <td className="px-3 py-2"><div className="flex gap-1"><Button className="px-2 py-1" icon={Pencil} onClick={()=>onEdit(a)} disabled={!perms.canEdit}>แก้ไข</Button><Button className="px-2 py-1" icon={Trash2} onClick={()=>onDelete(a)} disabled={!perms.canDelete}>ลบ</Button></div></td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length===0 ? <div className="p-6 text-center text-slate-500">ไม่พบรายการ</div> : null}
        </div>
      </section>
    </main>
  );
}

function Confirm({ title, message, onConfirm, onCancel }: any) {
  return (
    <div className="fixed inset-0 bg-black/30 backdrop-blur-sm flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-2xl p-6 max-w-md w-full">
        <div className="text-lg font-semibold mb-1">{title}</div>
        <div className="text-sm text-slate-600 mb-4">{message}</div>
        <div className="flex justify-end gap-2"><Button onClick={onCancel}>ยกเลิก</Button><Button className="bg-red-600 text-white" onClick={onConfirm} icon={Trash2}>ลบเลย</Button></div>
      </div>
    </div>
  );
}
