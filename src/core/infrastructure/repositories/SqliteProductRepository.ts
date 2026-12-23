import { getDb, uuid, now } from '@/utils/db/database';
import { Product } from '@/core/domain/catalog/types';
import {
  IProductRepository,
  ProductWithStock,
  CreateProductWithStockDTO,
  UpdateProductDTO,
} from '@/core/application/ports/IProductRepository';

function mapRow(row: any): Product {
  return {
    id: row.id,
    companyId: row.company_id,
    categoryId: row.category_id ?? undefined,
    name: row.name,
    description: row.description ?? undefined,
    sku: row.sku,
    barcode: row.barcode ?? undefined,
    unitOfMeasure: row.unit_of_measure as Product['unitOfMeasure'],
    costPrice: Number(row.cost_price),
    salePrice: Number(row.sale_price),
    wholesalePrice: row.wholesale_price != null ? Number(row.wholesale_price) : undefined,
    specialPrice: row.special_price != null ? Number(row.special_price) : undefined,
    minStockAlert: Number(row.min_stock_alert),
    maxStock: row.max_stock != null ? Number(row.max_stock) : undefined,
    tracksLotsAndExpiry: row.tracks_lots_and_expiry === 1,
    hasVariants: row.has_variants === 1,
    imageUrl: row.image_url ?? undefined,
    storageLocation: row.storage_location ?? undefined,
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SqliteProductRepository implements IProductRepository {

  async findAll(companyId: string): Promise<Product[]> {
    const db = await getDb();
    const rows = await db.select<any[]>(
      'SELECT * FROM products WHERE company_id = ? ORDER BY created_at DESC',
      [companyId]
    );
    return (rows || []).map(mapRow);
  }

  async findAllWithStock(companyId: string): Promise<ProductWithStock[]> {
    return this.getProductsWithStock(companyId);
  }

  async getProductsWithStock(companyId: string): Promise<ProductWithStock[]> {
    const db = await getDb();
    const prods = await db.select<any[]>(
      'SELECT * FROM products WHERE company_id = ? ORDER BY created_at DESC',
      [companyId]
    );
    const stocks = await db.select<any[]>(
      'SELECT * FROM inventory_stock WHERE company_id = ?',
      [companyId]
    );

    const stockMap = new Map<string, { physical: number; reserved: number; available: number; warehouseId: string }>();
    for (const s of stocks || []) {
      const prev = stockMap.get(s.product_id) || { physical: 0, reserved: 0, available: 0, warehouseId: '' };
      prev.physical += Number(s.physical_stock || 0);
      prev.reserved += Number(s.reserved_stock || 0);
      prev.available += Number(s.available_stock || 0);
      if (!prev.warehouseId && s.warehouse_id) prev.warehouseId = s.warehouse_id;
      stockMap.set(s.product_id, prev);
    }

    return (prods || []).map((prod) => {
      const agg = stockMap.get(prod.id);
      return {
        ...mapRow(prod),
        physicalStock: agg?.physical ?? 0,
        reservedStock: agg?.reserved ?? 0,
        availableStock: agg?.available ?? 0,
        warehouseId: agg?.warehouseId ?? '',
      };
    });
  }

  async findById(id: string): Promise<Product | null> {
    const db = await getDb();
    const rows = await db.select<any[]>('SELECT * FROM products WHERE id = ?', [id]);
    return rows.length > 0 ? mapRow(rows[0]) : null;
  }

  async create(dto: CreateProductWithStockDTO): Promise<Product> {
    const db = await getDb();
    const id = uuid();
    await db.execute(
      `INSERT INTO products
         (id, company_id, name, description, sku, barcode,
          unit_of_measure, cost_price, sale_price, wholesale_price, special_price,
          min_stock_alert, tracks_lots_and_expiry, storage_location, active)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id, dto.companyId, dto.name, dto.description ?? null,
        dto.sku, dto.barcode ?? null, dto.unitOfMeasure ?? 'UNIDAD',
        dto.costPrice ?? 0, dto.salePrice ?? 0,
        dto.wholesalePrice ?? null, dto.specialPrice ?? null,
        dto.minStockAlert ?? 0,
        dto.tracksLotsAndExpiry ? 1 : 0,
        dto.storageLocation ?? null, 1,
      ]
    );

    // Resolver warehouseId (si no viene en DTO, tomar el depósito por defecto)
    let warehouseId = dto.warehouseId;
    if (!warehouseId) {
      const whs = await db.select<any[]>(
        'SELECT id FROM warehouses WHERE company_id = ? ORDER BY is_default DESC LIMIT 1',
        [dto.companyId]
      );
      warehouseId = whs[0]?.id;
    }

    if (warehouseId) {
      const stockId = uuid();
      const initialQty = dto.initialStock ?? 0;
      await db.execute(
        `INSERT OR IGNORE INTO inventory_stock (id, company_id, warehouse_id, product_id, physical_stock, reserved_stock)
         VALUES (?, ?, ?, ?, ?, 0)`,
        [stockId, dto.companyId, warehouseId, id, initialQty]
      );
      if (initialQty > 0) {
        await db.execute(
          `INSERT INTO stock_movements
             (id, company_id, warehouse_id, product_id, movement_type,
              quantity, balance_physical_after, balance_reserved_after, balance_available_after, notes)
           VALUES (?,?,?,?,?,?,?,0,?,?)`,
          [uuid(), dto.companyId, warehouseId, id, 'INGRESO_AJUSTE',
           initialQty, initialQty, initialQty, 'Stock inicial de alta de producto']
        );
      }
    }

    return (await this.findById(id))!;
  }

  async update(id: string, data: UpdateProductDTO): Promise<Product> {
    const db = await getDb();
    const fields: string[] = ['updated_at = ?'];
    const values: any[] = [now()];

    if (data.name !== undefined) {
      fields.push('name = ?');
      values.push(data.name);
    }
    if ('description' in data) {
      fields.push('description = ?');
      values.push(data.description ?? null);
    }
    if (data.sku !== undefined) {
      fields.push('sku = ?');
      values.push(data.sku);
    }
    if ('barcode' in data) {
      fields.push('barcode = ?');
      values.push(data.barcode ?? null);
    }
    if (data.unitOfMeasure !== undefined) {
      fields.push('unit_of_measure = ?');
      values.push(data.unitOfMeasure);
    }
    if (data.costPrice !== undefined) {
      fields.push('cost_price = ?');
      values.push(data.costPrice);
    }
    if (data.salePrice !== undefined) {
      fields.push('sale_price = ?');
      values.push(data.salePrice);
    }
    if ('wholesalePrice' in data) {
      fields.push('wholesale_price = ?');
      values.push(data.wholesalePrice ?? null);
    }
    if ('specialPrice' in data) {
      fields.push('special_price = ?');
      values.push(data.specialPrice ?? null);
    }
    if (data.minStockAlert !== undefined) {
      fields.push('min_stock_alert = ?');
      values.push(data.minStockAlert);
    }
    if ('storageLocation' in data) {
      fields.push('storage_location = ?');
      values.push(data.storageLocation ?? null);
    }
    if (data.active !== undefined) {
      fields.push('active = ?');
      values.push(data.active ? 1 : 0);
    }

    values.push(id);
    await db.execute(
      `UPDATE products SET ${fields.join(', ')} WHERE id = ?`,
      values
    );
    return (await this.findById(id))!;
  }

  async bulkUpdatePrices(
    companyId: string,
    updates: { id: string; salePrice: number; costPrice?: number }[]
  ): Promise<void> {
    const db = await getDb();
    for (const u of updates) {
      await db.execute(
        `UPDATE products SET sale_price = ?,
          cost_price = COALESCE(?, cost_price)
         WHERE id = ? AND company_id = ?`,
        [u.salePrice, u.costPrice ?? null, u.id, companyId]
      );
    }
  }
}
