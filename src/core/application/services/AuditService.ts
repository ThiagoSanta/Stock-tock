import { getDb, uuid, now } from '@/utils/db/database';
import { AuditLogEntry, UserRole } from '@/core/domain/security/types';

export interface LogActionParams {
  companyId: string;
  userName: string;
  userRole: UserRole;
  module: 'INVENTARIO' | 'CATALOGO' | 'VENTAS' | 'CAJA' | 'CLIENTES' | 'PROVEEDORES' | 'SEGURIDAD';
  action: string;
  entityId?: string;
  entityName?: string;
  details?: string;
}

export class AuditService {
  /**
   * Registra una acción en el libro inmutable de auditoría local (SQLite).
   * Se ejecuta de forma asíncrona no bloqueante para no frenar la interfaz de usuario.
   */
  static async logAction(params: LogActionParams): Promise<void> {
    try {
      if (!params.companyId) return;
      const db = await getDb();
      const payload = JSON.stringify({
        userName: params.userName || 'Sistema',
        userRole: params.userRole || 'ADMIN',
        entityName: params.entityName || null,
        details: params.details || null,
      });

      await db.execute(
        `INSERT INTO audit_log (id, company_id, table_name, record_id, action, new_data, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          uuid(),
          params.companyId,
          params.module,
          params.entityId || '',
          params.action,
          payload,
          params.userName || 'Sistema',
          now(),
        ]
      );
    } catch (err) {
      console.warn('Advertencia no crítica: Error al registrar evento de auditoría:', err);
    }
  }

  /**
   * Obtiene los eventos de auditoría con filtros opcionales desde SQLite.
   */
  static async getLogs(
    companyId: string,
    options?: {
      module?: string;
      limit?: number;
    }
  ): Promise<AuditLogEntry[]> {
    try {
      if (!companyId) return [];
      const db = await getDb();
      const limit = options?.limit || 100;
      const hasModuleFilter = options?.module && options.module !== 'ALL';

      const rows = hasModuleFilter
        ? await db.select<any[]>(
            `SELECT * FROM audit_log WHERE company_id = ? AND table_name = ? ORDER BY created_at DESC LIMIT ?`,
            [companyId, options!.module, limit]
          )
        : await db.select<any[]>(
            `SELECT * FROM audit_log WHERE company_id = ? ORDER BY created_at DESC LIMIT ?`,
            [companyId, limit]
          );

      return (rows || []).map((row: any) => {
        let parsed: any = {};
        try {
          if (row.new_data) parsed = JSON.parse(row.new_data);
        } catch {
          // Silencioso
        }

        return {
          id: row.id,
          companyId: row.company_id,
          userName: parsed.userName || row.created_by || 'Sistema',
          userRole: (parsed.userRole || 'ADMIN') as UserRole,
          module: row.table_name,
          action: row.action,
          entityId: row.record_id || undefined,
          entityName: parsed.entityName || undefined,
          details: parsed.details || undefined,
          createdAt: row.created_at,
        };
      });
    } catch (err) {
      console.error('Error al consultar logs de auditoría:', err);
      return [];
    }
  }
}
