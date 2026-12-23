import { getDb, withTransaction, uuid, now } from '@/utils/db/database';
import { invalidateCompanyContext } from '@/utils/db/companyContext';
import { ISettingsRepository } from '@/core/application/ports/ISettingsRepository';
import { CompanySettings, WarehouseSettings } from '@/core/domain/settings/types';

export class SqliteSettingsRepository implements ISettingsRepository {

  async getCompany(id?: string): Promise<CompanySettings> {
    const db = await getDb();
    const rows = await db.select<any[]>(
      id
        ? 'SELECT * FROM companies WHERE id = ? LIMIT 1'
        : 'SELECT * FROM companies LIMIT 1',
      id ? [id] : []
    );
    if (!rows || rows.length === 0) {
      throw new Error('No se pudo cargar la configuración de la empresa.');
    }
    const d = rows[0];
    return {
      id: d.id,
      name: d.name,
      taxId: d.tax_id ?? undefined,
      primaryCurrency: d.primary_currency,
      logoUrl: d.logo_url ?? undefined,
      updatedAt: d.updated_at,
    };
  }

  async updateCompany(
    id: string,
    data: Partial<Omit<CompanySettings, 'id' | 'updatedAt'>>
  ): Promise<CompanySettings> {
    const db = await getDb();
    const fields: string[] = [];
    const values: any[] = [];

    if (data.name !== undefined) { fields.push('name = ?'); values.push(data.name); }
    if ('taxId' in data) { fields.push('tax_id = ?'); values.push(data.taxId ?? null); }
    if ('logoUrl' in data) { fields.push('logo_url = ?'); values.push(data.logoUrl ?? null); }
    if (data.primaryCurrency !== undefined) { fields.push('primary_currency = ?'); values.push(data.primaryCurrency); }

    if (fields.length > 0) {
      values.push(id);
      await db.execute(`UPDATE companies SET ${fields.join(', ')} WHERE id = ?`, values);
      invalidateCompanyContext();
    }
    return this.getCompany(id);
  }

  async getWarehouses(companyId: string): Promise<WarehouseSettings[]> {
    const db = await getDb();
    const rows = await db.select<any[]>(
      'SELECT * FROM warehouses WHERE company_id = ? ORDER BY created_at ASC',
      [companyId]
    );
    return (rows || []).map((r) => ({
      id: r.id,
      companyId: r.company_id,
      name: r.name,
      code: r.code,
      address: r.address ?? undefined,
      isDefault: r.is_default === 1,
      active: r.active === 1,
      createdAt: r.created_at,
    }));
  }

  async createWarehouse(
    data: Omit<WarehouseSettings, 'id' | 'createdAt'>
  ): Promise<WarehouseSettings> {
    const db = await getDb();
    const id = uuid();
    const createdAt = now();
    await db.execute(
      `INSERT INTO warehouses (id, company_id, name, code, address, is_default, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, data.companyId, data.name, data.code, data.address ?? null,
        data.isDefault ? 1 : 0, data.active ? 1 : 0, createdAt,
      ]
    );
    return { id, createdAt, ...data };
  }

  async setDefaultWarehouse(companyId: string, warehouseId: string): Promise<void> {
    await withTransaction(async (db) => {
      await db.execute('UPDATE warehouses SET is_default = 0 WHERE company_id = ?', [companyId]);
      await db.execute(
        'UPDATE warehouses SET is_default = 1 WHERE id = ? AND company_id = ?',
        [warehouseId, companyId]
      );
    });
    invalidateCompanyContext();
  }
}
