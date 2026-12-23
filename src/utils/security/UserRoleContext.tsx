import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { UserRole, UserProfile, RolePermissions, ROLE_PERMISSIONS } from '@/core/domain/security/types';
import { AuditService } from '@/core/application/services/AuditService';
import { getCompanyContext } from '@/utils/db/companyContext';
import { useAuth } from '@/utils/security/AuthContext';

export const ROLE_AVATAR_COLORS: Record<UserRole, string> = {
  ADMIN: 'bg-zinc-900 dark:bg-zinc-700',
  CASHIER: 'bg-emerald-600',
  WAREHOUSE: 'bg-amber-600',
};

export const DEFAULT_PROFILES: UserProfile[] = [
  {
    id: 'user-admin',
    name: 'Admin / Gerencia',
    role: 'ADMIN',
    email: 'gerencia@empresa.com',
    avatarColor: 'bg-slate-900',
  },
  {
    id: 'user-cashier-1',
    name: 'Cajero Mostrador (Turno 1)',
    role: 'CASHIER',
    email: 'caja1@empresa.com',
    avatarColor: 'bg-emerald-600',
  },
  {
    id: 'user-warehouse-1',
    name: 'Encargado Depósito Central',
    role: 'WAREHOUSE',
    email: 'deposito@empresa.com',
    avatarColor: 'bg-amber-600',
  },
];

interface UserRoleContextType {
  currentUser: UserProfile;
  permissions: RolePermissions;
  availableProfiles: UserProfile[];
  switchProfile: (profile: UserProfile) => Promise<void>;
  createProfile: (profile: Omit<UserProfile, 'id'>) => void;
  updateProfile: (id: string, updates: Partial<Omit<UserProfile, 'id'>>) => void;
  deleteProfile: (id: string) => boolean;
}

const UserRoleContext = createContext<UserRoleContextType | undefined>(undefined);

export function UserRoleProvider({ children }: { children: React.ReactNode }) {
  const { user, membership } = useAuth();

  const [profiles, setProfiles] = useState<UserProfile[]>(() => {
    try {
      const saved = localStorage.getItem('stocktock_user_profiles');
      return saved ? JSON.parse(saved) : DEFAULT_PROFILES;
    } catch {
      return DEFAULT_PROFILES;
    }
  });

  const [currentUser, setCurrentUser] = useState<UserProfile>(() => {
    try {
      const saved = localStorage.getItem('stocktock_active_profile');
      if (saved) {
        const parsed = JSON.parse(saved);
        const match = profiles.find((p) => p.id === parsed.id);
        if (match) return match;
      }
    } catch {
      // Fallback
    }
    return profiles[0] || DEFAULT_PROFILES[0];
  });

  // Sincronizar con el rol real verificado en base de datos cuando exista membresía remota
  useEffect(() => {
    if (user && membership && user.id !== 'local-user') {
      setCurrentUser({
        id: user.id,
        name: membership.fullName || user.email || 'Operador',
        role: membership.role,
        email: user.email,
        avatarColor: ROLE_AVATAR_COLORS[membership.role] || 'bg-zinc-900',
      });
    }
  }, [user, membership]);

  const permissions = ROLE_PERMISSIONS[currentUser.role] || ROLE_PERMISSIONS.CASHIER;

  const switchProfile = useCallback(async (newProfile: UserProfile) => {
    const oldName = currentUser.name;
    const oldRole = currentUser.role;
    setCurrentUser(newProfile);
    try {
      localStorage.setItem('stocktock_active_profile', JSON.stringify(newProfile));
    } catch {
      // Silencioso
    }

    // Registrar cambio de turno u operador en Auditoría
    try {
      const companyCtx = await getCompanyContext();
      if (companyCtx?.companyId) {
        await AuditService.logAction({
          companyId: companyCtx.companyId,
          userName: newProfile.name,
          userRole: newProfile.role,
          module: 'SEGURIDAD',
          action: 'CAMBIO_OPERADOR_SESION',
          details: `Cambio de operador: "${oldName}" (${oldRole}) -> "${newProfile.name}" (${newProfile.role})`,
        });
      }
    } catch {
      // Silencioso
    }
  }, [currentUser.name, currentUser.role]);

  const createProfile = useCallback((profileData: Omit<UserProfile, 'id'>) => {
    const newProfile: UserProfile = {
      ...profileData,
      id: `user-${Date.now().toString().slice(-6)}`,
    };
    setProfiles((prev) => {
      const updated = [...prev, newProfile];
      try {
        localStorage.setItem('stocktock_user_profiles', JSON.stringify(updated));
      } catch {
        // Silencioso
      }
      return updated;
    });
  }, []);

  const updateProfile = useCallback((id: string, updates: Partial<Omit<UserProfile, 'id'>>) => {
    setProfiles((prev) => {
      const updated = prev.map((p) => (p.id === id ? { ...p, ...updates } : p));
      try {
        localStorage.setItem('stocktock_user_profiles', JSON.stringify(updated));
      } catch {
        // Silencioso
      }
      return updated;
    });
    setCurrentUser((prev) => {
      if (prev.id !== id) return prev;
      const next = { ...prev, ...updates };
      try {
        localStorage.setItem('stocktock_active_profile', JSON.stringify(next));
      } catch {
        // Silencioso
      }
      return next;
    });
  }, []);

  const deleteProfile = useCallback((id: string): boolean => {
    if (profiles.length <= 1) return false;
    const updated = profiles.filter((p) => p.id !== id);
    if (updated.length === profiles.length) return false;

    setProfiles(updated);
    try {
      localStorage.setItem('stocktock_user_profiles', JSON.stringify(updated));
    } catch {
      // Silencioso
    }

    if (currentUser.id === id && updated[0]) {
      setCurrentUser(updated[0]);
      try {
        localStorage.setItem('stocktock_active_profile', JSON.stringify(updated[0]));
      } catch {
        // Silencioso
      }
    }
    return true;
  }, [profiles, currentUser.id]);

  const contextValue = useMemo(
    () => ({
      currentUser,
      permissions,
      availableProfiles: profiles,
      switchProfile,
      createProfile,
      updateProfile,
      deleteProfile,
    }),
    [currentUser, permissions, profiles, switchProfile, createProfile, updateProfile, deleteProfile]
  );

  return (
    <UserRoleContext.Provider value={contextValue}>
      {children}
    </UserRoleContext.Provider>
  );
}

export function useUserRole() {
  const context = useContext(UserRoleContext);
  if (!context) {
    throw new Error('useUserRole debe utilizarse dentro de un UserRoleProvider');
  }
  return context;
}
