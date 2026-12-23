/**
 * companyContext.ts (SQLite version)
 * Reemplaza la versión de Supabase. Lee la empresa y depósito por defecto
 * directamente desde SQLite local.
 */
import { getDb } from '@/utils/db/database';

export interface CompanyContext {
  companyId: string;
  companyName: string;
  defaultWarehouseId: string;
}

let cachedContext: CompanyContext | null = null;
let pendingPromise: Promise<CompanyContext | null> | null = null;

export async function getCompanyContext(): Promise<CompanyContext | null> {
  if (cachedContext) return cachedContext;
  if (pendingPromise) return pendingPromise;

  pendingPromise = (async () => {
    try {
      const db = await getDb();
      const companies = await db.select<any[]>('SELECT id, name FROM companies LIMIT 1');
      if (!companies || companies.length === 0) return null;

      const company = companies[0];
      const warehouses = await db.select<any[]>(
        'SELECT id FROM warehouses WHERE company_id = ? AND is_default = 1 LIMIT 1',
        [company.id]
      );

      cachedContext = {
        companyId: company.id,
        companyName: company.name,
        defaultWarehouseId: warehouses?.length > 0 ? warehouses[0].id : '',
      };
      return cachedContext;
    } finally {
      pendingPromise = null;
    }
  })();

  return pendingPromise;
}

export function invalidateCompanyContext(): void {
  cachedContext = null;
}
