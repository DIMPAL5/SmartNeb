import React, { useState, useEffect, useCallback } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
} from "react-native";
import { apiClient } from "../../api/client";
import { useAuth } from "../../context/AuthContext";
import { useSocket } from "../../context/SocketContext";
import { AppHaptics } from "../../utils/haptics";
import {
  getAllKnownAccounts,
  getLocalAssignments,
  setLocalCareTeamAssignment,
  getLocalAuditEvents,
  recordLocalAuditEvent,
  LocalAssignmentsState,
} from "../../utils/adminRegistry";

type AdminTab = "allocate" | "accounts" | "devices" | "audit";
type RoleFilter = "all" | "patient" | "doctor" | "caregiver" | "admin";

interface NormalizedUser {
  id: string;
  fullName: string;
  email: string;
  role: string;
  patientId?: string | null;
  doctorId?: string | null;
  caregiverId?: string | null;
  source: "cloud" | "local" | "demo";
  createdAt?: string;
}

interface NormalizedPatient {
  id: string;
  fullName: string;
  email: string;
  mrn: string;
}

interface NormalizedStaff {
  id: string;
  fullName: string;
  email: string;
  subtitle: string;
}

export const AdminDashboardScreen = () => {
  const { user } = useAuth();
  const { latestVitalsUpdate, nebulizerState, isFirebaseConnected, isConnected, setNebulizerRelay } =
    useSocket();

  const [activeTab, setActiveTab] = useState<AdminTab>("allocate");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [users, setUsers] = useState<NormalizedUser[]>([]);
  const [patients, setPatients] = useState<NormalizedPatient[]>([]);
  const [doctors, setDoctors] = useState<NormalizedStaff[]>([]);
  const [caregivers, setCaregivers] = useState<NormalizedStaff[]>([]);
  const [assignments, setAssignments] = useState<LocalAssignmentsState>({
    doctorAssignments: [],
    caregiverAssignments: [],
  });
  const [devices, setDevices] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [selectedPatientId, setSelectedPatientId] = useState<string>("");
  const [refreshing, setRefreshing] = useState(false);
  const [savingAssign, setSavingAssign] = useState(false);
  const [cloudOnline, setCloudOnline] = useState(false);

  const fetchAdminData = useCallback(async () => {
    try {
      // 1. Always load local/known accounts, allocations, and audit trail
      const [knownAccounts, localAssign, localAudit] = await Promise.all([
        getAllKnownAccounts(),
        getLocalAssignments(),
        getLocalAuditEvents(),
      ]);

      const mergedUsersMap = new Map<string, NormalizedUser>();
      for (const acc of knownAccounts) {
        mergedUsersMap.set(acc.email.trim().toLowerCase(), {
          id: acc.user.userId,
          fullName: acc.user.fullName,
          email: acc.email,
          role: acc.user.role,
          patientId: acc.user.patientId,
          doctorId: acc.user.doctorId,
          caregiverId: acc.user.caregiverId,
          source: acc.source || "local",
          createdAt: acc.createdAt,
        });
      }

      let resolvedAssignments: LocalAssignmentsState = localAssign;
      let resolvedPatients: NormalizedPatient[] = [];
      let resolvedDoctors: NormalizedStaff[] = [];
      let resolvedCaregivers: NormalizedStaff[] = [];
      let resolvedDevices: any[] = [];
      let resolvedAudit: any[] = localAudit;
      let isCloud = false;

      // 2. Try live backend admin endpoints if cloud is online
      try {
        const [uRes, dRes, aRes, lRes] = await Promise.all([
          apiClient.get("/admin/users", { timeout: 6000 }),
          apiClient.get("/devices", { timeout: 6000 }),
          apiClient.get("/admin/assignments", { timeout: 6000 }),
          apiClient.get("/admin/audit-logs", { timeout: 6000 }).catch(() => ({ data: { logs: [] } })),
        ]);

        isCloud = true;

        if (Array.isArray(uRes.data?.users)) {
          for (const u of uRes.data.users) {
            const roleNames = Array.isArray(u.roles) ? u.roles.map((r: any) => r.role) : [];
            const primaryRole =
              ["super_admin", "admin", "doctor", "caregiver", "patient"].find((r) =>
                roleNames.includes(r),
              ) || "patient";
            mergedUsersMap.set(u.email.trim().toLowerCase(), {
              id: u.id,
              fullName: u.fullName,
              email: u.email,
              role: primaryRole,
              patientId: u.patientProfile?.id || null,
              doctorId: u.doctorProfile?.id || null,
              caregiverId: u.caregiverProfile?.id || null,
              source: "cloud",
              createdAt: u.createdAt,
            });
          }
        }

        if (Array.isArray(dRes.data?.devices)) {
          resolvedDevices = dRes.data.devices;
        }

        if (aRes.data?.patients) {
          resolvedPatients = aRes.data.patients.map((p: any) => ({
            id: p.id,
            fullName: p.fullName,
            email: p.user?.email || "",
            mrn: p.mrn || "MRN-N/A",
          }));
          resolvedDoctors = (aRes.data.doctors || []).map((d: any) => ({
            id: d.id,
            fullName: d.fullName,
            email: d.user?.email || "",
            subtitle: d.specialty || "Pulmonology",
          }));
          resolvedCaregivers = (aRes.data.caregivers || []).map((c: any) => ({
            id: c.id,
            fullName: c.fullName,
            email: c.user?.email || "",
            subtitle: c.relation || "Caregiver",
          }));
          resolvedAssignments = {
            doctorAssignments: (aRes.data.doctorAssignments || []).map((x: any) => ({
              patientId: x.patientId,
              staffId: x.doctorId,
            })),
            caregiverAssignments: (aRes.data.caregiverAssignments || []).map((x: any) => ({
              patientId: x.patientId,
              staffId: x.caregiverId,
            })),
          };
        }

        if (Array.isArray(lRes.data?.logs) && lRes.data.logs.length > 0) {
          resolvedAudit = [...localAudit, ...lRes.data.logs];
        }
      } catch {
        isCloud = false;
      }

      const allUsers = Array.from(mergedUsersMap.values());

      // Populate patients / doctors / caregivers from known accounts if cloud offline
      if (resolvedPatients.length === 0) {
        resolvedPatients = allUsers
          .filter((u) => u.role === "patient")
          .map((u) => {
            const pid = u.patientId || u.id;
            return {
              id: pid,
              fullName: u.fullName,
              email: u.email,
              mrn: pid === "Patient1" ? "MRN-PATIENT-001" : `MRN-${pid.slice(0, 8).toUpperCase()}`,
            };
          });
      }
      if (resolvedDoctors.length === 0) {
        resolvedDoctors = allUsers
          .filter((u) => u.role === "doctor")
          .map((u) => ({
            id: u.doctorId || u.id,
            fullName: u.fullName,
            email: u.email,
            subtitle: "Pulmonology & Respiratory Care",
          }));
      }
      if (resolvedCaregivers.length === 0) {
        resolvedCaregivers = allUsers
          .filter((u) => u.role === "caregiver")
          .map((u) => ({
            id: u.caregiverId || u.id,
            fullName: u.fullName,
            email: u.email,
            subtitle: "Primary Caregiver",
          }));
      }

      setCloudOnline(isCloud);
      setUsers(allUsers);
      setPatients(resolvedPatients);
      setDoctors(resolvedDoctors);
      setCaregivers(resolvedCaregivers);
      setAssignments(resolvedAssignments);
      setDevices(resolvedDevices);
      setAuditLogs(resolvedAudit);

      if (resolvedPatients.length > 0) {
        setSelectedPatientId((prev) =>
          prev && resolvedPatients.some((p) => p.id === prev) ? prev : resolvedPatients[0].id,
        );
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchAdminData();
  }, [fetchAdminData]);

  const handleToggleAssignment = async (
    kind: "doctor" | "caregiver",
    staff: NormalizedStaff,
    currentlyAssigned: boolean,
  ) => {
    if (!selectedPatientId) {
      Alert.alert("Select a Patient", "Please choose a patient first.");
      return;
    }

    const action: "assign" | "unassign" = currentlyAssigned ? "unassign" : "assign";
    const patientObj = patients.find((p) => p.id === selectedPatientId);

    setSavingAssign(true);
    await AppHaptics.triggerSelection();

    try {
      // Update backend if online
      if (cloudOnline) {
        try {
          await apiClient.post("/admin/assignments", {
            patientId: selectedPatientId,
            kind,
            staffId: staff.id,
            action,
          });
        } catch (err: any) {
          console.warn("Cloud assignment fallback to local:", err?.message);
        }
      }

      // Always persist locally so mobile Doctor & Caregiver portals update immediately
      const updated = await setLocalCareTeamAssignment({
        patientId: selectedPatientId,
        kind,
        staffId: staff.id,
        action,
      });
      setAssignments(updated);

      await recordLocalAuditEvent(
        action === "assign" ? "CARE_TEAM_ASSIGNED" : "CARE_TEAM_UNASSIGNED",
        user?.fullName || "Admin",
        `${patientObj?.fullName || selectedPatientId} ↔ ${staff.fullName} (${kind})`,
      );
      const updatedLogs = await getLocalAuditEvents();
      setAuditLogs((prev) => (cloudOnline ? prev : updatedLogs));
      await AppHaptics.triggerSuccess();
    } catch (e: any) {
      await AppHaptics.triggerError();
      Alert.alert("Assignment Error", e?.message || "Could not update assignment.");
    } finally {
      setSavingAssign(false);
    }
  };

  const handleEmergencyStopHardware = async () => {
    await AppHaptics.triggerHeavyImpact();
    const ok = await setNebulizerRelay(false, "MANUAL");
    await recordLocalAuditEvent(
      "ADMIN_FORCE_STOP",
      user?.fullName || "Admin",
      "Emergency relay cutoff sent to Patient1 ESP32",
    );
    Alert.alert(
      ok ? "Relay Stopped" : "Command Failed",
      ok
        ? "Admin Force Stop delivered to ESP32 (Patient1) via Firebase."
        : "Could not reach Firebase RTDB.",
    );
  };

  const patientCount = users.filter((u) => u.role === "patient").length;
  const doctorCount = users.filter((u) => u.role === "doctor").length;
  const caregiverCount = users.filter((u) => u.role === "caregiver").length;
  const totalAssignments =
    assignments.doctorAssignments.length + assignments.caregiverAssignments.length;

  const filteredUsers =
    roleFilter === "all" ? users : users.filter((u) => u.role === roleFilter);

  const selectedPatient = patients.find((p) => p.id === selectedPatientId);
  const hwVitals = latestVitalsUpdate?.telemetry || {};

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.scroll}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            fetchAdminData();
          }}
          tintColor="#38bdf8"
        />
      }
    >
      {/* Header */}
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Admin Command Console</Text>
          <Text style={styles.subtitle}>
            Manage Accounts, Care-Team Allocations & IoT Fleet
          </Text>
        </View>
        <View
          style={[
            styles.modeBadge,
            { backgroundColor: cloudOnline ? "#10b981" : isFirebaseConnected ? "#0284c7" : "#f59e0b" },
          ]}
        >
          <Text style={styles.modeBadgeText}>
            {cloudOnline ? "CLOUD + LOCAL" : isFirebaseConnected ? "FIREBASE + LOCAL" : "LOCAL"}
          </Text>
        </View>
      </View>

      {/* Top Account & System KPI Cards */}
      <View style={styles.kpiGrid}>
        <View style={[styles.kpiCard, styles.kpiHighlight]}>
          <Text style={styles.kpiVal}>{users.length}</Text>
          <Text style={styles.kpiLab}>Total Accounts Created</Text>
          <Text style={styles.kpiSub}>
            {patientCount}P • {doctorCount}D • {caregiverCount}C
          </Text>
        </View>
        <View style={styles.kpiCard}>
          <Text style={[styles.kpiVal, { color: "#10b981" }]}>{totalAssignments}</Text>
          <Text style={styles.kpiLab}>Active Allocations</Text>
          <Text style={styles.kpiSub}>
            {assignments.doctorAssignments.length} Doc • {assignments.caregiverAssignments.length} CG
          </Text>
        </View>
        <View style={styles.kpiCard}>
          <Text style={[styles.kpiVal, { color: "#f59e0b" }]}>
            {Math.max(devices.length, isFirebaseConnected ? 1 : 0)}
          </Text>
          <Text style={styles.kpiLab}>IoT Devices</Text>
          <Text style={styles.kpiSub}>
            {isFirebaseConnected || isConnected ? "ESP32 Online" : "Standby"}
          </Text>
        </View>
      </View>

      {/* Navigation Tabs */}
      <View style={styles.tabRow}>
        {(
          [
            { id: "allocate", label: "🔗 Allot Team" },
            { id: "accounts", label: `👥 Accounts (${users.length})` },
            { id: "devices", label: "📡 Devices" },
            { id: "audit", label: "🛡️ Activity" },
          ] as { id: AdminTab; label: string }[]
        ).map((tab) => (
          <TouchableOpacity
            key={tab.id}
            style={[styles.tabBtn, activeTab === tab.id && styles.tabBtnActive]}
            onPress={() => {
              AppHaptics.triggerSelection();
              setActiveTab(tab.id);
            }}
          >
            <Text style={[styles.tabBtnText, activeTab === tab.id && styles.tabBtnTextActive]}>
              {tab.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* TAB 1: ALLOCATE PATIENTS TO DOCTORS & CAREGIVERS */}
      {activeTab === "allocate" && (
        <View>
          <Text style={styles.sectionHeader}>1. Select Patient to Allot</Text>
          {patients.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>No patient accounts created yet.</Text>
            </View>
          ) : (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.hScroll}>
              {patients.map((p) => {
                const isSelected = p.id === selectedPatientId;
                return (
                  <TouchableOpacity
                    key={p.id}
                    style={[styles.patientChip, isSelected && styles.patientChipActive]}
                    onPress={() => {
                      AppHaptics.triggerSelection();
                      setSelectedPatientId(p.id);
                    }}
                  >
                    <Text
                      style={[
                        styles.patientChipName,
                        isSelected && styles.patientChipNameActive,
                      ]}
                    >
                      {p.fullName}
                    </Text>
                    <Text style={styles.patientChipSub}>{p.mrn}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}

          {selectedPatient && (
            <>
              <View style={styles.selectedBanner}>
                <Text style={styles.selectedBannerText}>
                  Managing Care Team for:{" "}
                  <Text style={{ color: "#38bdf8", fontWeight: "800" }}>
                    {selectedPatient.fullName}
                  </Text>
                </Text>
                {savingAssign && <ActivityIndicator size="small" color="#38bdf8" />}
              </View>

              {/* Assign Doctor */}
              <Text style={styles.sectionHeader}>2. Allot Doctor to Patient</Text>
              {doctors.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Text style={styles.emptyText}>No doctor accounts available.</Text>
                </View>
              ) : (
                doctors.map((doc) => {
                  const isAssigned = assignments.doctorAssignments.some(
                    (a) => a.patientId === selectedPatientId && a.staffId === doc.id,
                  );
                  return (
                    <TouchableOpacity
                      key={doc.id}
                      style={[styles.assignCard, isAssigned && styles.assignCardActive]}
                      onPress={() => handleToggleAssignment("doctor", doc, isAssigned)}
                      disabled={savingAssign}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={styles.staffName}>🩺 {doc.fullName}</Text>
                        <Text style={styles.staffSub}>
                          {doc.subtitle} • {doc.email}
                        </Text>
                      </View>
                      <View style={[styles.actionPill, isAssigned && styles.actionPillAssigned]}>
                        <Text
                          style={[
                            styles.actionPillText,
                            isAssigned && styles.actionPillTextAssigned,
                          ]}
                        >
                          {isAssigned ? "✓ Allotted (Remove)" : "+ Allot Doctor"}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  );
                })
              )}

              {/* Assign Caregiver */}
              <Text style={styles.sectionHeader}>3. Allot Caregiver to Patient</Text>
              {caregivers.length === 0 ? (
                <View style={styles.emptyCard}>
                  <Text style={styles.emptyText}>No caregiver accounts available.</Text>
                </View>
              ) : (
                caregivers.map((cg) => {
                  const isAssigned = assignments.caregiverAssignments.some(
                    (a) => a.patientId === selectedPatientId && a.staffId === cg.id,
                  );
                  return (
                    <TouchableOpacity
                      key={cg.id}
                      style={[styles.assignCard, isAssigned && styles.assignCardActive]}
                      onPress={() => handleToggleAssignment("caregiver", cg, isAssigned)}
                      disabled={savingAssign}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={styles.staffName}>🤝 {cg.fullName}</Text>
                        <Text style={styles.staffSub}>
                          {cg.subtitle} • {cg.email}
                        </Text>
                      </View>
                      <View style={[styles.actionPill, isAssigned && styles.actionPillAssigned]}>
                        <Text
                          style={[
                            styles.actionPillText,
                            isAssigned && styles.actionPillTextAssigned,
                          ]}
                        >
                          {isAssigned ? "✓ Allotted (Remove)" : "+ Allot Caregiver"}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  );
                })
              )}
            </>
          )}

          {/* Current Allocation Matrix */}
          <Text style={styles.sectionHeader}>Current Care-Team Allocations</Text>
          {patients.map((p) => {
            const docNames = assignments.doctorAssignments
              .filter((a) => a.patientId === p.id)
              .map((a) => doctors.find((d) => d.id === a.staffId)?.fullName || a.staffId);
            const cgNames = assignments.caregiverAssignments
              .filter((a) => a.patientId === p.id)
              .map((a) => caregivers.find((c) => c.id === a.staffId)?.fullName || a.staffId);
            return (
              <View key={`summary-${p.id}`} style={styles.summaryCard}>
                <Text style={styles.summaryPatient}>👤 {p.fullName}</Text>
                <Text style={styles.summaryLine}>
                  Doctor: {docNames.length > 0 ? docNames.join(", ") : "Unassigned"}
                </Text>
                <Text style={styles.summaryLine}>
                  Caregiver: {cgNames.length > 0 ? cgNames.join(", ") : "Unassigned"}
                </Text>
              </View>
            );
          })}
        </View>
      )}

      {/* TAB 2: ACCOUNTS CREATED IN THE APP */}
      {activeTab === "accounts" && (
        <View>
          <View style={styles.accountBanner}>
            <Text style={styles.accountBannerTitle}>
              Total Accounts Created: {users.length}
            </Text>
            <Text style={styles.accountBannerSub}>
              Patients: {patientCount} • Doctors: {doctorCount} • Caregivers: {caregiverCount} • Admins:{" "}
              {users.filter((u) => u.role === "admin" || u.role === "super_admin").length}
            </Text>
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.hScroll}>
            {(["all", "patient", "doctor", "caregiver", "admin"] as RoleFilter[]).map((rf) => (
              <TouchableOpacity
                key={rf}
                style={[styles.filterChip, roleFilter === rf && styles.filterChipActive]}
                onPress={() => {
                  AppHaptics.triggerSelection();
                  setRoleFilter(rf);
                }}
              >
                <Text
                  style={[
                    styles.filterChipText,
                    roleFilter === rf && styles.filterChipTextActive,
                  ]}
                >
                  {rf.toUpperCase()}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {filteredUsers.map((u) => (
            <View key={u.email} style={styles.userCard}>
              <View style={styles.rowBetween}>
                <Text style={styles.userName}>{u.fullName}</Text>
                <View style={styles.roleBadge}>
                  <Text style={styles.roleBadgeText}>{u.role.toUpperCase()}</Text>
                </View>
              </View>
              <Text style={styles.userEmail}>{u.email}</Text>
              <View style={styles.rowBetween}>
                <Text style={styles.userMeta}>Source: {u.source.toUpperCase()}</Text>
                {u.createdAt ? (
                  <Text style={styles.userMeta}>
                    {new Date(u.createdAt).toLocaleDateString()}
                  </Text>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      )}

      {/* TAB 3: IOT DEVICES & LIVE ESP32 HARDWARE */}
      {activeTab === "devices" && (
        <View>
          <Text style={styles.sectionHeader}>Live ESP32 Hardware (Firebase Node: Patient1)</Text>
          <View style={styles.devCard}>
            <View style={styles.rowBetween}>
              <Text style={styles.devCode}>SmartNeb-ESP32 (Patient1)</Text>
              <Text
                style={[
                  styles.statusTag,
                  { color: isFirebaseConnected ? "#10b981" : "#f59e0b" },
                ]}
              >
                {isFirebaseConnected ? "ONLINE" : "CONNECTING"}
              </Text>
            </View>
            <Text style={styles.devMeta}>
              SpO2: {hwVitals.spo2 ?? "--"}% • Heart Rate: {hwVitals.bpm ?? "--"} BPM • Temp:{" "}
              {hwVitals.bodyTemperature ?? hwVitals.temperature ?? "--"}°C
            </Text>
            <Text style={styles.devMeta}>
              Relay: {nebulizerState?.relay ? "ACTIVE (ON)" : "INACTIVE (OFF)"} • Mode:{" "}
              {nebulizerState?.mode || "AUTO"}
            </Text>
            <TouchableOpacity style={styles.stopBtn} onPress={handleEmergencyStopHardware}>
              <Text style={styles.stopBtnText}>🛑 Admin Emergency Relay Cutoff</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.sectionHeader}>Cloud Registered Devices ({devices.length})</Text>
          {devices.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>
                {cloudOnline
                  ? "No cloud devices registered in PostgreSQL yet."
                  : "Cloud backend offline — showing live Firebase hardware node above."}
              </Text>
            </View>
          ) : (
            devices.map((d) => (
              <View key={d.id} style={styles.devCard}>
                <View style={styles.rowBetween}>
                  <Text style={styles.devCode}>{d.deviceCode}</Text>
                  <Text
                    style={[
                      styles.statusTag,
                      { color: d.status === "online" ? "#10b981" : "#f59e0b" },
                    ]}
                  >
                    {(d.status || "unknown").toUpperCase()}
                  </Text>
                </View>
                <Text style={styles.devMeta}>
                  Assigned Patient: {d.patient?.fullName || "Unassigned"}
                </Text>
                <Text style={styles.devMeta}>
                  Firmware: {d.firmware || "v2.0"} | State: {d.nebulizerState || "OFF"}
                </Text>
              </View>
            ))
          )}
        </View>
      )}

      {/* TAB 4: AUDIT & ACTIVITY LOGS */}
      {activeTab === "audit" && (
        <View>
          <Text style={styles.sectionHeader}>Platform & Allocation Activity</Text>
          {auditLogs.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>
                No activity recorded yet. Account creations, sign-ins, and care-team allocations will appear here.
              </Text>
            </View>
          ) : (
            auditLogs.slice(0, 30).map((log, idx) => (
              <View key={log.id || idx} style={styles.auditCard}>
                <View style={styles.rowBetween}>
                  <Text style={styles.auditAction}>{log.action}</Text>
                  <Text style={styles.auditTime}>
                    {new Date(log.createdAt || Date.now()).toLocaleTimeString()}
                  </Text>
                </View>
                <Text style={styles.auditActor}>By: {log.actorName || "System"}</Text>
                {log.detail ? <Text style={styles.auditDetail}>{log.detail}</Text> : null}
              </View>
            ))
          )}
        </View>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0f172a" },
  scroll: { padding: 16, paddingBottom: 40 },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 14,
    gap: 10,
  },
  title: { color: "#f8fafc", fontSize: 22, fontWeight: "900" },
  subtitle: { color: "#94a3b8", fontSize: 12, marginTop: 2 },
  modeBadge: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8 },
  modeBadgeText: { color: "#ffffff", fontSize: 10, fontWeight: "800" },
  kpiGrid: { flexDirection: "row", gap: 8, marginBottom: 16 },
  kpiCard: {
    flex: 1,
    backgroundColor: "#1e293b",
    borderRadius: 14,
    padding: 12,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#334155",
  },
  kpiHighlight: { borderColor: "#38bdf8" },
  kpiVal: { color: "#38bdf8", fontSize: 24, fontWeight: "900" },
  kpiLab: { color: "#cbd5e1", fontSize: 11, fontWeight: "700", marginTop: 2, textAlign: "center" },
  kpiSub: { color: "#64748b", fontSize: 10, marginTop: 2, textAlign: "center" },
  tabRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 16 },
  tabBtn: {
    backgroundColor: "#1e293b",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#334155",
  },
  tabBtnActive: { backgroundColor: "#0284c7", borderColor: "#38bdf8" },
  tabBtnText: { color: "#94a3b8", fontSize: 12, fontWeight: "700" },
  tabBtnTextActive: { color: "#ffffff" },
  sectionHeader: {
    color: "#e2e8f0",
    fontSize: 15,
    fontWeight: "800",
    marginTop: 12,
    marginBottom: 8,
  },
  hScroll: { marginBottom: 10 },
  patientChip: {
    backgroundColor: "#1e293b",
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginRight: 8,
  },
  patientChipActive: {
    backgroundColor: "rgba(56, 189, 248, 0.16)",
    borderColor: "#38bdf8",
  },
  patientChipName: { color: "#cbd5e1", fontSize: 13, fontWeight: "700" },
  patientChipNameActive: { color: "#38bdf8" },
  patientChipSub: { color: "#64748b", fontSize: 10, marginTop: 2 },
  selectedBanner: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: "rgba(56, 189, 248, 0.1)",
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.3)",
    marginBottom: 6,
  },
  selectedBannerText: { color: "#cbd5e1", fontSize: 13 },
  assignCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1e293b",
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#334155",
    gap: 8,
  },
  assignCardActive: {
    borderColor: "#10b981",
    backgroundColor: "rgba(16, 185, 129, 0.08)",
  },
  staffName: { color: "#f8fafc", fontSize: 14, fontWeight: "700" },
  staffSub: { color: "#94a3b8", fontSize: 11, marginTop: 2 },
  actionPill: {
    backgroundColor: "rgba(56, 189, 248, 0.15)",
    borderWidth: 1,
    borderColor: "#38bdf8",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  actionPillAssigned: {
    backgroundColor: "rgba(16, 185, 129, 0.18)",
    borderColor: "#10b981",
  },
  actionPillText: { color: "#38bdf8", fontSize: 11, fontWeight: "700" },
  actionPillTextAssigned: { color: "#34d399" },
  summaryCard: {
    backgroundColor: "#1e293b",
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#334155",
  },
  summaryPatient: { color: "#f8fafc", fontSize: 14, fontWeight: "800", marginBottom: 4 },
  summaryLine: { color: "#94a3b8", fontSize: 12, marginTop: 2 },
  accountBanner: {
    backgroundColor: "rgba(56, 189, 248, 0.12)",
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: "rgba(56, 189, 248, 0.35)",
    marginBottom: 10,
  },
  accountBannerTitle: { color: "#38bdf8", fontSize: 16, fontWeight: "800" },
  accountBannerSub: { color: "#cbd5e1", fontSize: 12, marginTop: 4 },
  filterChip: {
    backgroundColor: "#1e293b",
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginRight: 6,
  },
  filterChipActive: { backgroundColor: "#0284c7", borderColor: "#38bdf8" },
  filterChipText: { color: "#94a3b8", fontSize: 11, fontWeight: "700" },
  filterChipTextActive: { color: "#ffffff" },
  userCard: {
    backgroundColor: "#1e293b",
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#334155",
  },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  userName: { color: "#f8fafc", fontSize: 15, fontWeight: "700" },
  userEmail: { color: "#94a3b8", fontSize: 12, marginTop: 2, marginBottom: 4 },
  userMeta: { color: "#64748b", fontSize: 10 },
  roleBadge: {
    backgroundColor: "rgba(56, 189, 248, 0.15)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  roleBadgeText: { color: "#38bdf8", fontSize: 10, fontWeight: "800" },
  devCard: {
    backgroundColor: "#1e293b",
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: "#334155",
  },
  devCode: { color: "#f8fafc", fontSize: 15, fontWeight: "800" },
  statusTag: { fontWeight: "800", fontSize: 12 },
  devMeta: { color: "#94a3b8", fontSize: 12, marginTop: 4 },
  stopBtn: {
    backgroundColor: "#ef4444",
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: "center",
    marginTop: 12,
  },
  stopBtnText: { color: "#ffffff", fontWeight: "800", fontSize: 13 },
  auditCard: {
    backgroundColor: "#1e293b",
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: "#334155",
  },
  auditAction: { color: "#38bdf8", fontSize: 13, fontWeight: "800" },
  auditTime: { color: "#64748b", fontSize: 11 },
  auditActor: { color: "#f8fafc", fontSize: 12, marginTop: 2 },
  auditDetail: { color: "#94a3b8", fontSize: 11, marginTop: 2 },
  emptyCard: {
    backgroundColor: "#1e293b",
    borderRadius: 12,
    padding: 16,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#334155",
  },
  emptyText: { color: "#94a3b8", fontSize: 12, textAlign: "center" },
});
