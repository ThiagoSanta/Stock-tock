import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { UserRole, UserProfile, RolePermissions, ROLE_PERMISSIONS } from '@/core/domain/security/types';
import { AuditService } from '@/core/application/services/AuditService';
import { getCompanyContext } from '@/utils/db/companyContext';
import { getDb, uuid } from '@/utils/db/database';
import { useAuth } from '@/utils/security/AuthContext';

export const ROLE_AVATAR_COLORS: Record<UserRole, string> = {
  ADMIN: 'bg-zinc-900 dark:bg-zinc-700',
  CASHIER: 'bg-emerald-600',
  WAREHOUSE: 'bg-amber-600',
};

export interface OperatorProfile extends UserProfile {
  hasPin?: boolean;
}

export const DEFAULT_PROFILES: OperatorProfile[] = [
  {
    id: 'user-owner-1',
    name: 'Socio 1 (Dueño)',
    role: 'ADMIN',
    avatarColor: 'bg-slate-900',
    hasPin: false,
  },
  {
    id: 'user-owner-2',
    name: 'Socio 2 (Dueño)',
    role: 'ADMIN',
    avatarColor: 'bg-zinc-700',
    hasPin: false,
  },
];

async function hashPin(pin: string): Promise<string> {
  const clean = pin.trim();
  if (!clean) return '';
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const data = new TextEncoder().encode(`stocktock:${clean}`);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return clean;
}

interface UserRoleContextType {
  currentUser: OperatorProfile;
  permissions: RolePermissions;
  availableProfiles: OperatorProfile[];
  switchProfile: (profile: OperatorProfile, pin?: string) => Promise<void>;
  createProfile: (profile: Omit<OperatorProfile, 'id'> & { pin?: string }) => Promise<void>;
  updateProfile: (id: string, updates: Partial<Omit<OperatorProfile, 'id'>> & { pin?: string }) => Promise<void>;
  deleteProfile: (id: string) => Promise<boolean>;
}

const UserRoleContext = createContext<UserRoleContextType | undefined>(undefined);

export function UserRoleProvider({ children }: { children: React.ReactNode }) {
  const { user, membership } = useAuth();

  const [profiles, setProfiles] = useState<OperatorProfile[]>(DEFAULT_PROFILES);
  const [pinHashes, setPinHashes] = useState<Record<string, string>>({});
  const [currentUser, setCurrentUser] = useState<OperatorProfile>(() => {
    try {
      const saved = localStorage.getItem('stocktock_active_profile');
      if (saved) return JSON.parse(saved);
    } catch {
      // Fallback
    }
    return DEFAULT_PROFILES[0];
  });

  // Cargar perfiles nominales desde SQLite (y migrar si la tabla está vacía)
  useEffect(() => {
    (async () => {
      try {
        const ctx = await getCompanyContext();
        if (!ctx?.companyId) return;
        const db = await getDb();
        let rows = await db.select<any[]>(
          'SELECT * FROM users WHERE company_id = ? AND active = 1 ORDER BY created_at ASC',
          [ctx.companyId]
        );

        if (!rows || rows.length === 0) {
          for (const def of DEFAULT_PROFILES) {
            await db.execute(
              `INSERT OR IGNORE INTO users (id, company_id, name, role, pin_hash, avatar_color, active)
               VALUES (?, ?, ?, ?, NULL, ?, 1)`,
              [def.id, ctx.companyId, def.name, def.role, def.avatarColor]
            );
          }
          rows = await db.select<any[]>(
            'SELECT * FROM users WHERE company_id = ? AND active = 1 ORDER BY created_at ASC',
            [ctx.companyId]
          );
        }

        const loaded: OperatorProfile[] = [];
        const hashes: Record<string, string> = {};
        for (const r of rows || []) {
          loaded.push({
            id: r.id,
            name: r.name,
            role: (r.role || 'ADMIN') as UserRole,
            avatarColor: r.avatar_color || ROLE_AVATAR_COLORS[(r.role as UserRole) || 'ADMIN'],
            hasPin: Boolean(r.pin_hash),
          });
          if (r.pin_hash) hashes[r.id] = r.pin_hash;
        }

        if (loaded.length > 0) {
          setProfiles(loaded);
          setPinHashes(hashes);
          setCurrentUser((prev) => loaded.find((p) => p.id === prev.id) || loaded[0]);
        }
      } catch (err) {
        console.warn('[UserRoleContext] Error cargando operadores desde SQLite:', err);
      }
    })();
  }, []);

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

  const switchProfile = useCallback(async (newProfile: OperatorProfile, pin?: string) => {
    const expectedHash = pinHashes[newProfile.id];
    if (expectedHash) {
      const providedHash = await hashPin(pin || '');
      if (providedHash !== expectedHash) {
        throw new Error('PIN incorrecto para el operador seleccionado.');
      }
    }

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
  }, [currentUser.name, currentUser.role, pinHashes]);

  const createProfile = useCallback(async (profileData: Omit<OperatorProfile, 'id'> & { pin?: string }) => {
    const id = uuid();
    const pinHash = profileData.pin ? await hashPin(profileData.pin) : null;
    const newProfile: OperatorProfile = {
      id,
      name: profileData.name,
      role: profileData.role,
      avatarColor: profileData.avatarColor || ROLE_AVATAR_COLORS[profileData.role],
      hasPin: Boolean(pinHash),
    };

    try {
      const ctx = await getCompanyContext();
      if (ctx?.companyId) {
        const db = await getDb();
        await db.execute(
          `INSERT INTO users (id, company_id, name, role, pin_hash, avatar_color, active)
           VALUES (?, ?, ?, ?, ?, ?, 1)`,
          [id, ctx.companyId, newProfile.name, newProfile.role, pinHash, newProfile.avatarColor]
        );
      }
    } catch {
      // Silencioso
    }

    if (pinHash) setPinHashes((prev) => ({ ...prev, [id]: pinHash }));
    setProfiles((prev) => [...prev, newProfile]);
  }, []);

  const updateProfile = useCallback(async (id: string, updates: Partial<Omit<OperatorProfile, 'id'>> & { pin?: string }) => {
    const hasNewPin = updates.pin !== undefined;
    const newPinHash = updates.pin ? await hashPin(updates.pin) : null;

    try {
      const db = await getDb();
      const fields: string[] = [];
      const values: any[] = [];
      if (updates.name !== undefined) { fields.push('name = ?'); values.push(updates.name); }
      if (updates.role !== undefined) { fields.push('role = ?'); values.push(updates.role); }
      if (updates.avatarColor !== undefined) { fields.push('avatar_color = ?'); values.push(updates.avatarColor); }
      if (hasNewPin) { fields.push('pin_hash = ?'); values.push(newPinHash); }
      if (fields.length > 0) {
        values.push(id);
        await db.execute(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, values);
      }
    } catch {
      // Silencioso
    }

    if (hasNewPin) {
      setPinHashes((prev) => {
        const copy = { ...prev };
        if (newPinHash) copy[id] = newPinHash;
        else delete copy[id];
        return copy;
      });
    }

    const cleanUpdates: Partial<OperatorProfile> = {
      ...(updates.name !== undefined ? { name: updates.name } : {}),
      ...(updates.role !== undefined ? { role: updates.role } : {}),
      ...(updates.avatarColor !== undefined ? { avatarColor: updates.avatarColor } : {}),
      ...(hasNewPin ? { hasPin: Boolean(newPinHash) } : {}),
    };

    setProfiles((prev) => prev.map((p) => (p.id === id ? { ...p, ...cleanUpdates } : p)));
    setCurrentUser((prev) => {
      if (prev.id !== id) return prev;
      const next = { ...prev, ...cleanUpdates };
      try {
        localStorage.setItem('stocktock_active_profile', JSON.stringify(next));
      } catch {
        // Silencioso
      }
      return next;
    });
  }, []);

  const deleteProfile = useCallback(async (id: string): Promise<boolean> => {
    if (profiles.length <= 1) return false;
    const updated = profiles.filter((p) => p.id !== id);
    if (updated.length === profiles.length) return false;

    try {
      const db = await getDb();
      await db.execute('UPDATE users SET active = 0 WHERE id = ?', [id]);
    } catch {
      // Silencioso
    }

    setProfiles(updated);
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
