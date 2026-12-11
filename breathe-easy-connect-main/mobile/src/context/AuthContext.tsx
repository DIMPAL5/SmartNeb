import React, { createContext, useContext, useState, useEffect } from "react";
import { storage } from "../utils/storage";
import { apiClient } from "../api/client";
import { registerForPushNotificationsAsync } from "../utils/notifications";
import {
  BUILTIN_DEMO_ACCOUNTS,
  KEY_LOCAL_ACTIVE_USER,
  getAllKnownAccounts,
  recordLocalAuditEvent,
  saveLocalAccount,
} from "../utils/adminRegistry";

export type AppRole = "patient" | "doctor" | "caregiver" | "admin" | "super_admin";

export interface UserContext {
  userId: string;
  email: string;
  fullName: string;
  role: AppRole;
  patientId: string | null;
  doctorId: string | null;
  caregiverId: string | null;
  phone?: string;
}

interface AuthContextType {
  user: UserContext | null;
  isLoading: boolean;
  login: (email: string, pass: string) => Promise<void>;
  register: (email: string, pass: string, fullName: string, role: AppRole) => Promise<void>;
  loginDirectHardware: (role?: AppRole) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  updateUserContext: (partial: Partial<UserContext>) => void;
}

const LOCAL_SESSION_TOKEN = "local-firebase-session";

function isServerUnreachable(err: any): boolean {
  if (!err) return false;
  if (!err.response) return true;
  const status = err.response.status;
  return typeof status === "number" && status >= 500;
}

const AuthContext = createContext<AuthContextType>({} as AuthContextType);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserContext | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const persistLocalSession = async (userData: UserContext, token = LOCAL_SESSION_TOKEN) => {
    await storage.setItem("accessToken", token);
    await storage.setItem(KEY_LOCAL_ACTIVE_USER, JSON.stringify(userData));
    setUser(userData);
  };

  const refreshUser = async () => {
    try {
      const token = await storage.getItem("accessToken");
      if (!token) {
        setUser(null);
        setIsLoading(false);
        return;
      }

      if (token === LOCAL_SESSION_TOKEN) {
        const cachedRaw = await storage.getItem(KEY_LOCAL_ACTIVE_USER);
        if (cachedRaw) {
          setUser(JSON.parse(cachedRaw));
        } else {
          setUser(null);
        }
        return;
      }

      const res = await apiClient.get("/auth/me", { timeout: 6000 });
      if (res.data?.user) {
        setUser(res.data.user);
        await storage.setItem(KEY_LOCAL_ACTIVE_USER, JSON.stringify(res.data.user));
        void registerForPushNotificationsAsync();
      }
    } catch (e: any) {
      if (isServerUnreachable(e)) {
        const cachedRaw = await storage.getItem(KEY_LOCAL_ACTIVE_USER);
        if (cachedRaw) {
          try {
            setUser(JSON.parse(cachedRaw));
            return;
          } catch {}
        }
      }
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  };

  const updateUserContext = (partial: Partial<UserContext>) => {
    setUser((prev) => {
      const next = prev ? { ...prev, ...partial } : null;
      if (next) {
        void storage.setItem(KEY_LOCAL_ACTIVE_USER, JSON.stringify(next));
      }
      return next;
    });
  };

  useEffect(() => {
    refreshUser();
  }, []);

  const login = async (email: string, pass: string) => {
    setIsLoading(true);
    const normalizedEmail = email.trim().toLowerCase();
    try {
      const res = await apiClient.post(
        "/auth/login",
        { email: normalizedEmail, password: pass },
        { timeout: 8000 }
      );
      if (res.data?.accessToken && res.data?.user) {
        await storage.setItem("accessToken", res.data.accessToken);
        if (res.data.refreshToken) {
          await storage.setItem("refreshToken", res.data.refreshToken);
        }
        await storage.setItem(KEY_LOCAL_ACTIVE_USER, JSON.stringify(res.data.user));
        await saveLocalAccount({
          email: normalizedEmail,
          password: pass,
          source: "cloud",
          user: res.data.user,
        });
        await recordLocalAuditEvent("USER_LOGIN", res.data.user.fullName, `${normalizedEmail} (${res.data.user.role})`);
        setUser(res.data.user);
        void registerForPushNotificationsAsync();
      }
    } catch (err: any) {
      // If server responded with an auth error (401/403/400), do not bypass unless unreachable
      if (!isServerUnreachable(err)) {
        throw err;
      }

      // Cloud backend unreachable: fall back to locally registered or built-in accounts (including admin)
      const allAccounts = await getAllKnownAccounts();
      const match = allAccounts.find(
        (a) => a.email.trim().toLowerCase() === normalizedEmail
      );

      if (!match) {
        throw new Error(
          "Cloud server is unreachable and no local account exists for this email yet. Tap 'Create Account' or use 'Direct Hardware Mode' below."
        );
      }

      if (match.password !== pass) {
        throw new Error("Invalid email or password.");
      }

      await recordLocalAuditEvent("USER_LOGIN", match.user.fullName, `${normalizedEmail} (${match.user.role})`);
      await persistLocalSession(match.user);
    } finally {
      setIsLoading(false);
    }
  };

  const register = async (email: string, pass: string, fullName: string, role: AppRole) => {
    setIsLoading(true);
    const normalizedEmail = email.trim().toLowerCase();
    const trimmedName = fullName.trim();

    if (pass.length < 8) {
      setIsLoading(false);
      throw new Error("Password must be at least 8 characters long.");
    }

    if (role === "admin" || role === "super_admin") {
      setIsLoading(false);
      throw new Error("Direct registration of administrative roles is forbidden.");
    }

    try {
      await apiClient.post(
        "/auth/signup",
        { email: normalizedEmail, password: pass, fullName: trimmedName, role },
        { timeout: 8000 }
      );
      await login(normalizedEmail, pass);
    } catch (err: any) {
      if (!isServerUnreachable(err)) {
        throw err;
      }

      // Cloud backend unreachable: create local account and register it for Admin visibility
      const allAccounts = await getAllKnownAccounts();
      const alreadyExists = allAccounts.some(
        (a) => a.email.trim().toLowerCase() === normalizedEmail
      );
      if (alreadyExists) {
        throw new Error("An account with this email already exists. Please Sign In.");
      }

      const idSuffix = Date.now().toString(36);
      const localUser: UserContext = {
        userId: `local-${idSuffix}`,
        email: normalizedEmail,
        fullName: trimmedName,
        role,
        patientId: role === "patient" ? `patient-${idSuffix}` : null,
        doctorId: role === "doctor" ? `doc-${idSuffix}` : null,
        caregiverId: role === "caregiver" ? `cg-${idSuffix}` : null,
      };

      await saveLocalAccount({
        email: normalizedEmail,
        password: pass,
        source: "local",
        createdAt: new Date().toISOString(),
        user: localUser,
      });
      await recordLocalAuditEvent("USER_REGISTERED", trimmedName, `${normalizedEmail} (${role})`);
      await persistLocalSession(localUser);
    } finally {
      setIsLoading(false);
    }
  };

  const loginDirectHardware = async (role: AppRole = "patient") => {
    setIsLoading(true);
    try {
      const safeRole: AppRole = role === "admin" || role === "super_admin" ? "patient" : role;
      const directUser: UserContext = {
        userId: "direct-hardware-patient1",
        email: "patient@smartneb.com",
        fullName: "SmartNeb Patient",
        role: safeRole,
        patientId: safeRole === "patient" ? "Patient1" : null,
        doctorId: safeRole === "doctor" ? "demo-doctor-1" : null,
        caregiverId: safeRole === "caregiver" ? "demo-caregiver-1" : null,
      };
      await persistLocalSession(directUser);
    } finally {
      setIsLoading(false);
    }
  };

  const logout = async () => {
    await storage.removeItem("accessToken");
    await storage.removeItem("refreshToken");
    await storage.removeItem(KEY_LOCAL_ACTIVE_USER);
    setUser(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        login,
        register,
        loginDirectHardware,
        logout,
        refreshUser,
        updateUserContext,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
