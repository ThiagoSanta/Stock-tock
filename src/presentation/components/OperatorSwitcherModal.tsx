import React, { useState } from 'react';
import { Shield, Plus, Check, Pencil, Trash2, Lock } from 'lucide-react';
import { useUserRole, ROLE_AVATAR_COLORS, OperatorProfile } from '@/utils/security/UserRoleContext';
import { UserRole } from '@/core/domain/security/types';
import { Modal, Button, Badge, Input, Select } from '@/presentation/components/ui';

interface OperatorSwitcherModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const ROLE_LABELS: Record<UserRole, string> = {
  ADMIN: 'Administrador (Acceso total & Costos)',
  CASHIER: 'Cajero / Ventas (Sin ver costos PPP)',
  WAREHOUSE: 'Encargado de Depósito (Gestión de Stock)',
};

export function OperatorSwitcherModal({ isOpen, onClose }: OperatorSwitcherModalProps) {
  const { currentUser, availableProfiles, switchProfile, createProfile, updateProfile, deleteProfile } = useUserRole();

  // Crear
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('ADMIN');
  const [newPin, setNewPin] = useState('');

  // Editar
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('ADMIN');
  const [editPin, setEditPin] = useState('');

  // Confirmar eliminación
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Verificación de PIN al cambiar a un operador protegido
  const [pinTarget, setPinTarget] = useState<OperatorProfile | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  const handleSelect = async (profile: OperatorProfile) => {
    setPinError(null);
    if (profile.id === currentUser.id) {
      onClose();
      return;
    }
    if (profile.hasPin) {
      setPinTarget(profile);
      setPinInput('');
      return;
    }
    await switchProfile(profile);
    onClose();
  };

  const handleVerifyPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinTarget) return;
    setPinError(null);
    try {
      await switchProfile(pinTarget, pinInput);
      setPinTarget(null);
      setPinInput('');
      onClose();
    } catch (err: any) {
      setPinError(err?.message || 'PIN incorrecto.');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;

    await createProfile({
      name: newName.trim(),
      role: newRole,
      avatarColor: ROLE_AVATAR_COLORS[newRole],
      pin: newPin.trim() || undefined,
    });

    setNewName('');
    setNewRole('ADMIN');
    setNewPin('');
    setShowAddForm(false);
  };

  const startEdit = (e: React.MouseEvent, profile: OperatorProfile) => {
    e.stopPropagation();
    setShowAddForm(false);
    setConfirmDeleteId(null);
    setPinTarget(null);
    setEditingId(profile.id);
    setEditName(profile.name);
    setEditRole(profile.role);
    setEditPin('');
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId || !editName.trim()) return;

    await updateProfile(editingId, {
      name: editName.trim(),
      role: editRole,
      avatarColor: ROLE_AVATAR_COLORS[editRole],
      ...(editPin.trim() ? { pin: editPin.trim() } : {}),
    });
    setEditingId(null);
    setEditPin('');
  };

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    await deleteProfile(id);
    setConfirmDeleteId(null);
    if (editingId === id) setEditingId(null);
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Control de Operador & Rol Activo"
      icon={<Shield className="w-3.5 h-3.5" />}
      size="md"
    >
      <div className="p-4 space-y-4">
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          Seleccioná el operador actual de este puesto de trabajo o administrá los perfiles disponibles.
        </p>

        {pinTarget && (
          <form
            onSubmit={handleVerifyPin}
            className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 space-y-2"
          >
            <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900 dark:text-amber-200">
              <Lock className="w-3.5 h-3.5" />
              <span>Ingresá el PIN de {pinTarget.name}</span>
            </div>
            {pinError && <p className="text-[11px] text-rose-700 dark:text-rose-300 font-semibold">{pinError}</p>}
            <div className="flex items-center gap-2">
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                autoFocus
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="PIN..."
                className="flex-1 h-8 px-2.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-mono"
              />
              <Button type="button" variant="ghost" size="sm" onClick={() => setPinTarget(null)}>
                Cancelar
              </Button>
              <Button type="submit" variant="primary" size="sm">
                Ingresar
              </Button>
            </div>
          </form>
        )}

        {/* Lista de Operadores Disponibles */}
        <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5">
          {availableProfiles.map((p) => {
            const isCurrent = p.id === currentUser.id;
            const isEditing = editingId === p.id;
            const isConfirmingDelete = confirmDeleteId === p.id;

            if (isEditing) {
              return (
                <form
                  key={p.id}
                  onSubmit={handleUpdate}
                  className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-300 dark:border-zinc-700 space-y-2.5"
                >
                  <span className="text-[11px] font-bold text-zinc-800 dark:text-zinc-200 uppercase tracking-wider block">
                    Editar Operador
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Input
                      label="Nombre"
                      required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      placeholder="Nombre del operador"
                    />
                    <Select
                      label="Rol Asignado"
                      value={editRole}
                      onChange={(e) => setEditRole(e.target.value as UserRole)}
                    >
                      <option value="CASHIER">Cajero / Mostrador</option>
                      <option value="WAREHOUSE">Encargado de Depósito</option>
                      <option value="ADMIN">Administrador</option>
                    </Select>
                  </div>
                  <Input
                    label="Nuevo PIN opcional (dejar vacío para mantener)"
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    value={editPin}
                    onChange={(e) => setEditPin(e.target.value)}
                    placeholder="Ej: 1234"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => setEditingId(null)}>
                      Cancelar
                    </Button>
                    <Button type="submit" variant="primary" size="sm">
                      Guardar Cambios
                    </Button>
                  </div>
                </form>
              );
            }

            return (
              <div
                key={p.id}
                role="button"
                tabIndex={0}
                onClick={() => handleSelect(p)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleSelect(p);
                  }
                }}
                className={`w-full p-2.5 rounded-lg border text-left flex items-center justify-between gap-2 transition-all cursor-pointer group ${
                  isCurrent
                    ? 'bg-zinc-50 dark:bg-zinc-800/80 border-zinc-900 dark:border-lime-500/60 shadow-2xs'
                    : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 hover:bg-zinc-50/70 dark:hover:bg-zinc-800/50'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-full ${p.avatarColor} text-white flex items-center justify-center text-xs font-bold shrink-0`}
                  >
                    {p.name.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-xs text-zinc-900 dark:text-zinc-100 truncate">
                        {p.name}
                      </span>
                      {isCurrent && (
                        <Badge variant="brand" mono>
                          ACTIVO
                        </Badge>
                      )}
                      {p.hasPin && (
                        <Lock className="w-3 h-3 text-zinc-400" aria-label="Protegido con PIN" />
                      )}
                    </div>
                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium block truncate">
                      {ROLE_LABELS[p.role]}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                  {isConfirmingDelete ? (
                    <div className="flex items-center gap-1 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-md px-1.5 py-0.5">
                      <button
                        type="button"
                        onClick={(e) => handleDelete(e, p.id)}
                        className="text-[11px] font-semibold text-red-600 dark:text-red-400 hover:underline px-1 cursor-pointer"
                      >
                        Eliminar
                      </button>
                      <span className="text-zinc-300 dark:text-zinc-700">|</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(null);
                        }}
                        className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400 hover:underline px-1 cursor-pointer"
                      >
                        No
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={(e) => startEdit(e, p)}
                        title="Modificar operador"
                        aria-label={`Modificar ${p.name}`}
                        className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-700/70 transition-colors cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      {availableProfiles.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingId(null);
                            setConfirmDeleteId(p.id);
                          }}
                          title="Eliminar operador"
                          aria-label={`Eliminar ${p.name}`}
                          className="p-1.5 rounded-md text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {isCurrent && (
                        <div className="w-5 h-5 ml-0.5 rounded-full bg-zinc-900 dark:bg-lime-400 text-white dark:text-zinc-950 flex items-center justify-center shrink-0">
                          <Check className="w-3 h-3" />
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Formulario para agregar nuevo operador */}
        {showAddForm ? (
          <form
            onSubmit={handleCreate}
            className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800/50 border border-zinc-200 dark:border-zinc-700 space-y-3"
          >
            <span className="text-xs font-bold text-zinc-800 dark:text-zinc-200 uppercase tracking-wider block">
              Nuevo Operador
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Input
                label="Nombre"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ej: Sofía (Caja 2)"
              />

              <Select
                label="Rol Asignado"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
              >
                <option value="CASHIER">Cajero / Mostrador</option>
                <option value="WAREHOUSE">Encargado de Depósito</option>
                <option value="ADMIN">Administrador</option>
              </Select>
            </div>

            <Input
              label="PIN numérico opcional (para proteger acceso)"
              type="password"
              inputMode="numeric"
              maxLength={8}
              value={newPin}
              onChange={(e) => setNewPin(e.target.value)}
              placeholder="Opcional (ej: 1234)"
            />

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button variant="ghost" size="sm" onClick={() => setShowAddForm(false)}>
                Cancelar
              </Button>
              <Button type="submit" variant="primary" size="sm">
                Guardar Perfil
              </Button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => {
              setEditingId(null);
              setConfirmDeleteId(null);
              setShowAddForm(true);
            }}
            className="w-full h-9 rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 hover:border-zinc-400 dark:hover:border-zinc-600 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer bg-white dark:bg-zinc-900"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Dar de alta otro operador / turno</span>
          </button>
        )}
      </div>
    </Modal>
  );
}
