import { getDb, withTransaction, nextDocumentNumber, uuid, now } from '@/utils/db/database';
import { Purchase, PurchaseStatus, Supplier } from '@/core/domain/purchases/types';
import {
  IPurchaseRepository,
  CreatePurchaseDTO,
  CreateSupplierDTO,
} from '@/core/application/ports/IPurchaseRepository';

export class SqlitePurchaseRepository implements IPurchaseRepository {

  async findById(purchaseId: string): Promise<Purchase | null> {
    const db = await getDb();
    const rows = await db.select<any[]>(
      `SELECT p.*, pi.id as item_id, pi.product_id, pi.variant_id, pi.product_name,
              pi.quantity_ordered, pi.quantity_received, pi.unit_cost, pi.subtotal
       FROM purchases p
       LEFT JOIN purchase_items pi ON pi.purchase_id = p.id
       WHERE p.id = ?`,
      [purchaseId]
    );
    if (!rows || rows.length === 0) return null;
    const r0 = rows[0];
    const purchase: Purchase = {
      id: r0.id,
      companyId: r0.company_id,
      warehouseId: r0.warehouse_id,
      supplierId: r0.supplier_id ?? undefined,
      supplierName: r0.supplier_name || '',
      purchaseNumber: r0.purchase_number,
      status: r0.status as PurchaseStatus,
      totalAmount: Number(r0.total_amount),
      notes: r0.notes ?? undefined,
      receivedAt: r0.received_at ?? undefined,
      createdAt: r0.created_at,
      updatedAt: r0.updated_at || r0.created_at,
      items: [],
    };
    for (const r of rows) {
      if (r.item_id) {
        purchase.items.push({
          id: r.item_id,
          purchaseId,
          productId: r.product_id,
          variantId: r.variant_id ?? undefined,
          productName: r.product_name || '',
          quantityOrdered: Number(r.quantity_ordered),
          quantityReceived: Number(r.quantity_received),
          unitCost: Number(r.unit_cost),
          subtotal: Number(r.subtotal),
        });
      }
    }
    return purchase;
  }

  async findPurchases(companyId: string, status?: PurchaseStatus): Promise<Purchase[]> {
    const db = await getDb();
    const sql = status
      ? `SELECT p.*, pi.id as item_id, pi.product_id, pi.variant_id, pi.product_name,
                pi.quantity_ordered, pi.quantity_received, pi.unit_cost, pi.subtotal
         FROM purchases p
         LEFT JOIN purchase_items pi ON pi.purchase_id = p.id
         WHERE p.company_id = ? AND p.status = ?
         ORDER BY p.created_at DESC`
      : `SELECT p.*, pi.id as item_id, pi.product_id, pi.variant_id, pi.product_name,
                pi.quantity_ordered, pi.quantity_received, pi.unit_cost, pi.subtotal
         FROM purchases p
         LEFT JOIN purchase_items pi ON pi.purchase_id = p.id
         WHERE p.company_id = ?
         ORDER BY p.created_at DESC`;
    const rows = await db.select<any[]>(sql, status ? [companyId, status] : [companyId]);
    const map = new Map<string, Purchase>();
    for (const r of rows || []) {
      let p = map.get(r.id);
      if (!p) {
        p = {
          id: r.id,
          companyId: r.company_id,
          warehouseId: r.warehouse_id,
          supplierId: r.supplier_id ?? undefined,
          supplierName: r.supplier_name || '',
          purchaseNumber: r.purchase_number,
          status: r.status as PurchaseStatus,
          totalAmount: Number(r.total_amount),
          notes: r.notes ?? undefined,
          receivedAt: r.received_at ?? undefined,
          createdAt: r.created_at,
          updatedAt: r.updated_at || r.created_at,
          items: [],
        };
        map.set(r.id, p);
      }
      if (r.item_id) {
        p.items.push({
          id: r.item_id,
          purchaseId: r.id,
          productId: r.product_id,
          variantId: r.variant_id ?? undefined,
          productName: r.product_name || '',
          quantityOrdered: Number(r.quantity_ordered),
          quantityReceived: Number(r.quantity_received),
          unitCost: Number(r.unit_cost),
          subtotal: Number(r.subtotal),
        });
      }
    }
    return Array.from(map.values());
  }

  async createPurchase(dto: CreatePurchaseDTO): Promise<Purchase> {
    const id = await withTransaction(async (db) => {
      const newId = uuid();
      const purchaseNumber = await nextDocumentNumber(db, dto.companyId, 'PURCHASE', 'OC');
      const totalAmount = dto.items.reduce((s, i) => s + i.quantityOrdered * i.unitCost, 0);

      await db.execute(
        `INSERT INTO purchases (id, company_id, warehouse_id, supplier_id, supplier_name, purchase_number,
           status, total_amount, notes)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [newId, dto.companyId, dto.warehouseId, dto.supplierId ?? null, dto.supplierName,
         purchaseNumber, 'EMITIDA', totalAmount, dto.notes ?? null]
      );

      for (const item of dto.items) {
        await db.execute(
          `INSERT INTO purchase_items (id, purchase_id, product_id, variant_id, product_name,
             quantity_ordered, quantity_received, unit_cost, subtotal)
           VALUES (?,?,?,?,?,?,0,?,?)`,
          [uuid(), newId, item.productId, item.variantId ?? null, item.productName,
           item.quantityOrdered, item.unitCost, item.quantityOrdered * item.unitCost]
        );
      }
      return newId;
    });

    return (await this.findById(id))!;
  }

  async receivePurchase(purchaseId: string, companyId: string): Promise<Purchase> {
    await withTransaction(async (db) => {
      const rows = await db.select<any[]>(
        `SELECT p.*, pi.id as item_id, pi.product_id, pi.variant_id, pi.product_name,
                pi.quantity_ordered, pi.quantity_received, pi.unit_cost, pi.subtotal
         FROM purchases p
         LEFT JOIN purchase_items pi ON pi.purchase_id = p.id
         WHERE p.id = ?`,
        [purchaseId]
      );
      if (!rows || rows.length === 0) throw new Error('Orden de compra no encontrada.');
      const r0 = rows[0];
      if (r0.company_id !== companyId) throw new Error('Orden de compra no pertenece a esta empresa.');
      if (r0.status === 'RECEPCION_TOTAL') throw new Error('Esta orden ya fue recibida.');
      if (r0.status === 'CANCELADA') throw new Error('No se puede recibir una orden de compra cancelada.');

      const receivedAt = now();
      for (const item of rows) {
        if (!item.item_id) continue;
        const qtyOrdered = Number(item.quantity_ordered);
        const unitCost = Number(item.unit_cost);

        // Calcular stock físico total en toda la empresa antes del ingreso (para PPP real multidepósito)
        const totalCompanyStockRows = await db.select<{ total_qty: number }[]>(
          `SELECT COALESCE(SUM(physical_stock), 0) as total_qty
           FROM inventory_stock
           WHERE company_id = ? AND product_id = ?`,
          [companyId, item.product_id]
        );
        const prevCompanyQty = Number(totalCompanyStockRows?.[0]?.total_qty ?? 0);

        const stockRows = await db.select<any[]>(
          `SELECT * FROM inventory_stock
           WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
           AND variant_id IS ?`,
          [companyId, r0.warehouse_id, item.product_id, item.variant_id ?? null]
        );

        let newPhysical: number;
        const reserved = stockRows.length > 0 ? Number(stockRows[0].reserved_stock || 0) : 0;
        if (stockRows.length > 0) {
          newPhysical = Number(stockRows[0].physical_stock) + qtyOrdered;
          await db.execute(
            'UPDATE inventory_stock SET physical_stock = ? WHERE id = ?',
            [newPhysical, stockRows[0].id]
          );
        } else {
          newPhysical = qtyOrdered;
          await db.execute(
            `INSERT INTO inventory_stock (id, company_id, warehouse_id, product_id, variant_id, physical_stock, reserved_stock)
             VALUES (?,?,?,?,?,?,0)`,
            [uuid(), companyId, r0.warehouse_id, item.product_id, item.variant_id ?? null, newPhysical]
          );
        }

        const prodRows = await db.select<any[]>('SELECT cost_price FROM products WHERE id = ?', [item.product_id]);
        if (prodRows.length > 0) {
          const prevCost = Number(prodRows[0].cost_price || 0);
          const ppp = prevCompanyQty > 0
            ? (prevCost * prevCompanyQty + unitCost * qtyOrdered) / (prevCompanyQty + qtyOrdered)
            : unitCost;
          await db.execute('UPDATE products SET cost_price = ? WHERE id = ?', [ppp, item.product_id]);
        }

        await db.execute(
          `INSERT INTO stock_movements
             (id, company_id, warehouse_id, product_id, variant_id, movement_type,
              reference_type, reference_id, quantity, balance_physical_after,
              balance_reserved_after, balance_available_after, unit_cost, created_at)
           VALUES (?,?,?,?,?,'INGRESO_COMPRA','PURCHASE',?,?,?,?,?,?,?)`,
          [uuid(), companyId, r0.warehouse_id, item.product_id, item.variant_id ?? null,
           purchaseId, qtyOrdered, newPhysical, reserved, newPhysical - reserved, unitCost, receivedAt]
        );
      }

      await db.execute(
        'UPDATE purchase_items SET quantity_received = quantity_ordered WHERE purchase_id = ?',
        [purchaseId]
      );

      await db.execute(
        'UPDATE purchases SET status = ?, received_at = ?, updated_at = ? WHERE id = ?',
        ['RECEPCION_TOTAL', receivedAt, receivedAt, purchaseId]
      );
    });

    return (await this.findById(purchaseId))!;
  }

  async findSuppliers(companyId: string): Promise<Supplier[]> {
    const db = await getDb();
    const rows = await db.select<any[]>(
      'SELECT * FROM suppliers WHERE company_id = ? AND active = 1 ORDER BY name ASC',
      [companyId]
    );
    return (rows || []).map((r) => ({
      id: r.id,
      companyId: r.company_id,
      name: r.name,
      taxId: r.tax_id ?? undefined,
      contactName: r.contact_name ?? undefined,
      email: r.email ?? undefined,
      phone: r.phone ?? undefined,
      address: r.address ?? undefined,
      active: r.active === 1,
      createdAt: r.created_at,
    }));
  }

  async createSupplier(dto: CreateSupplierDTO): Promise<Supplier> {
    const db = await getDb();
    const id = uuid();
    const createdAt = now();
    await db.execute(
      `INSERT INTO suppliers (id, company_id, name, tax_id, contact_name, phone, email, active, created_at)
       VALUES (?,?,?,?,?,?,?,1,?)`,
      [id, dto.companyId, dto.name, dto.taxId ?? null, dto.contactName ?? null,
       dto.phone ?? null, dto.email ?? null, createdAt]
    );
    return {
      id,
      companyId: dto.companyId,
      name: dto.name,
      taxId: dto.taxId,
      contactName: dto.contactName,
      phone: dto.phone,
      email: dto.email,
      active: true,
      createdAt,
    };
  }
}
