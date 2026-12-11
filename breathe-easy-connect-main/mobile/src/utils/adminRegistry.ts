import { storage } from "./storage";
import type { UserContext } from "../context/AuthContext";

export interface StoredLocalAccount {
  email: string;
  password: string;
  createdAt?: string;
  source?: "cloud" | "local" | "demo";
  user: UserContext;
}

export interface LocalAssignment {
  patientId: string;
  staffId: string;
}

export interface LocalAssignmentsState {
  doctorAssignments: LocalAssignment[];
  caregiverAssignments: LocalAssignment[];
}

export interface LocalAuditItem {
  id: string;
  action: string;
  actorName: string;
  detail: string;
  createdAt: string;
}

export const KEY_LOCAL_USERS = "localUsersRegistry";
export const KEY_LOCAL_ACTIVE_USER = "localActiveUser";
export const KEY_LOCAL_ASSIGNMENTS = "localCareTeamAssignments";
export const KEY_LOCAL_AUDIT = "localAdminAuditEvents";

export const BUILTIN_DEMO_ACCOUNTS: StoredLocalAccount[] = [
  {
    email: "patient@smartneb.com",
    password: "Patient@123",
    source: "demo",
    createdAt: "2026-10-01T09:00:00.000Z",
    user: {
      userId: "demo-patient-1",
      email: "patient@smartneb.com",
      fullName: "Jane Patient",
      role: "patient",
      patientId: "Patient1",
      doctorId: null,
      caregiverId: null,
    },
  },
  {
    email: "doctor@smartneb.com",
    password: "Doctor@123",
    source: "demo",
    createdAt: "2026-10-01T09:00:00.000Z",
    user: {
      userId: "demo-doctor-1",
      email: "doctor@smartneb.com",
      fullName: "Dr. Robert Smith",
      role: "doctor",
      patientId: null,
      doctorId: "demo-doctor-1",
      caregiverId: null,
    },
  },
  {
    email: "caregiver@smartneb.com",
    password: "Caregiver@123",
    source: "demo",
    createdAt: "2026-10-01T09:00:00.000Z",
    user: {
      userId: "demo-caregiver-1",
      email: "caregiver@smartneb.com",
      fullName: "Mary Caregiver",
      role: "caregiver",
      patientId: null,
      doctorId: null,
      caregiverId: "demo-caregiver-1",
    },
  },
  {
    email: "admin@smartneb.com",
    password: "Admin@123",
    source: "demo",
    createdAt: "2026-10-01T09:00:00.000Z",
    user: {
      userId: "demo-admin-1",
      email: "admin@smartneb.com",
      fullName: "System Administrator",
      role: "admin",
      patientId: null,
      doctorId: null,
      caregiverId: null,
    },
  },
];

const DEFAULT_ASSIGNMENTS: LocalAssignmentsState = {
  doctorAssignments: [{ patientId: "Patient1", staffId: "demo-doctor-1" }],
  caregiverAssignments: [{ patientId: "Patient1", staffId: "demo-caregiver-1" }],
};

export async function getLocalAccounts(): Promise<StoredLocalAccount[]> {
  try {
    const raw = await storage.getItem(KEY_LOCAL_USERS);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

export async function saveLocalAccount(account: StoredLocalAccount): Promise<void> {
  const accounts = await getLocalAccounts();
  const normalizedEmail = account.email.trim().toLowerCase();
  const existing = accounts.find((a) => a.email.trim().toLowerCase() === normalizedEmail);
  const filtered = accounts.filter((a) => a.email.trim().toLowerCase() !== normalizedEmail);
  filtered.push({
    ...account,
    email: normalizedEmail,
    createdAt: account.createdAt || existing?.createdAt || new Date().toISOString(),
  });
  await storage.setItem(KEY_LOCAL_USERS, JSON.stringify(filtered));
}

export async function getAllKnownAccounts(): Promise<StoredLocalAccount[]> {
  const local = await getLocalAccounts();
  const byEmail = new Map<string, StoredLocalAccount>();

  for (const demo of BUILTIN_DEMO_ACCOUNTS) {
    byEmail.set(demo.email.trim().toLowerCase(), demo);
  }
  for (const acc of local) {
    byEmail.set(acc.email.trim().toLowerCase(), acc);
  }

  return Array.from(byEmail.values());
}

export async function getLocalAssignments(): Promise<LocalAssignmentsState> {
  try {
    const raw = await storage.getItem(KEY_LOCAL_ASSIGNMENTS);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        Array.isArray(parsed.doctorAssignments) &&
        Array.isArray(parsed.caregiverAssignments)
      ) {
        return parsed;
      }
    }
  } catch {}
  return {
    doctorAssignments: [...DEFAULT_ASSIGNMENTS.doctorAssignments],
    caregiverAssignments: [...DEFAULT_ASSIGNMENTS.caregiverAssignments],
  };
}

export async function setLocalCareTeamAssignment(params: {
  patientId: string;
  kind: "doctor" | "caregiver";
  staffId: string;
  action: "assign" | "unassign";
}): Promise<LocalAssignmentsState> {
  const state = await getLocalAssignments();
  const key = params.kind === "doctor" ? "doctorAssignments" : "caregiverAssignments";
  const filtered = state[key].filter(
    (item) => !(item.patientId === params.patientId && item.staffId === params.staffId),
  );
  if (params.action === "assign") {
    filtered.push({ patientId: params.patientId, staffId: params.staffId });
  }
  const next: LocalAssignmentsState = { ...state, [key]: filtered };
  await storage.setItem(KEY_LOCAL_ASSIGNMENTS, JSON.stringify(next));
  return next;
}

export async function getLocalAuditEvents(): Promise<LocalAuditItem[]> {
  try {
    const raw = await storage.getItem(KEY_LOCAL_AUDIT);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

export async function recordLocalAuditEvent(
  action: string,
  actorName: string,
  detail: string,
): Promise<void> {
  const events = await getLocalAuditEvents();
  const entry: LocalAuditItem = {
    id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    action,
    actorName,
    detail,
    createdAt: new Date().toISOString(),
  };
  await storage.setItem(KEY_LOCAL_AUDIT, JSON.stringify([entry, ...events.slice(0, 49)]));
}

/**
 * Resolves patients assigned to a given doctor or caregiver from local storage
 * when the cloud backend is offline.
 */
export async function getLocalAssignedPatientsForStaff(
  role: "doctor" | "caregiver",
  staffId: string,
): Promise<any[]> {
  const [accounts, assignments] = await Promise.all([
    getAllKnownAccounts(),
    getLocalAssignments(),
  ]);
  const list =
    role === "doctor" ? assignments.doctorAssignments : assignments.caregiverAssignments;
  const assignedIds = new Set(
    list.filter((a) => a.staffId === staffId).map((a) => a.patientId),
  );

  const patientAccounts = accounts.filter((a) => a.user.role === "patient");
  const matched: any[] = [];
  const seenIds = new Set<string>();

  for (const acc of patientAccounts) {
    const pid = acc.user.patientId || acc.user.userId;
    if (assignedIds.has(pid) && !seenIds.has(pid)) {
      seenIds.add(pid);
      matched.push({
        id: pid,
        fullName: acc.user.fullName,
        email: acc.email,
        mrn: pid === "Patient1" ? "MRN-PATIENT-001" : `MRN-${pid.slice(0, 8).toUpperCase()}`,
        condition: "Asthma / Respiratory Care",
        spo2Threshold: 92,
        devices: [{ id: "esp32-1", deviceCode: "NEB-ESP32-01", status: "online" }],
      });
    }
  }

  return matched;
}
