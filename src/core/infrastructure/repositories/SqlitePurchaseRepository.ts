import { getDb, uuid, now } from '@/utils/db/database';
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
      ? 'SELECT id FROM purchases WHERE company_id = ? AND status = ? ORDER BY created_at DESC'
      : 'SELECT id FROM purchases WHERE company_id = ? ORDER BY created_at DESC';
    const rows = await db.select<any[]>(sql, status ? [companyId, status] : [companyId]);
    const result: Purchase[] = [];
    for (const r of rows || []) {
      const p = await this.findById(r.id);
      if (p) result.push(p);
    }
    return result;
  }

  async createPurchase(dto: CreatePurchaseDTO): Promise<Purchase> {
    const db = await getDb();
    const id = uuid();
    const purchaseNumber = `OC-${Date.now().toString().slice(-6)}`;
    const totalAmount = dto.items.reduce((s, i) => s + i.quantityOrdered * i.unitCost, 0);

    await db.execute(
      `INSERT INTO purchases (id, company_id, warehouse_id, supplier_id, supplier_name, purchase_number,
         status, total_amount, notes)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [id, dto.companyId, dto.warehouseId, dto.supplierId ?? null, dto.supplierName,
       purchaseNumber, 'EMITIDA', totalAmount, dto.notes ?? null]
    );

    for (const item of dto.items) {
      await db.execute(
        `INSERT INTO purchase_items (id, purchase_id, product_id, variant_id, product_name,
           quantity_ordered, quantity_received, unit_cost, subtotal)
         VALUES (?,?,?,?,?,?,0,?,?)`,
        [uuid(), id, item.productId, item.variantId ?? null, item.productName,
         item.quantityOrdered, item.unitCost, item.quantityOrdered * item.unitCost]
      );
    }

    return (await this.findById(id))!;
  }

  async receivePurchase(purchaseId: string, companyId: string): Promise<Purchase> {
    const db = await getDb();
    const purchase = await this.findById(purchaseId);
    if (!purchase) throw new Error('Orden de compra no encontrada.');
    if (purchase.status === 'RECEPCION_TOTAL') throw new Error('Esta orden ya fue recibida.');

    for (const item of purchase.items) {
      const stockRows = await db.select<any[]>(
        `SELECT * FROM inventory_stock
         WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
         AND (variant_id IS NULL OR variant_id = ?)`,
        [companyId, purchase.warehouseId, item.productId, item.variantId ?? null]
      );

      let newPhysical: number;
      if (stockRows.length > 0) {
        newPhysical = Number(stockRows[0].physical_stock) + item.quantityOrdered;
        await db.execute(
          'UPDATE inventory_stock SET physical_stock = ? WHERE id = ?',
          [newPhysical, stockRows[0].id]
        );
      } else {
        newPhysical = item.quantityOrdered;
        await db.execute(
          `INSERT INTO inventory_stock (id, company_id, warehouse_id, product_id, variant_id, physical_stock, reserved_stock)
           VALUES (?,?,?,?,?,?,0)`,
          [uuid(), companyId, purchase.warehouseId, item.productId, item.variantId ?? null, newPhysical]
        );
      }

      const prodRows = await db.select<any[]>('SELECT * FROM products WHERE id = ?', [item.productId]);
      if (prodRows.length > 0) {
        const prod = prodRows[0];
        const prevCost = Number(prod.cost_price);
        const prevQty = stockRows.length > 0 ? Number(stockRows[0].physical_stock) : 0;
        const newQty = item.quantityOrdered;
        const ppp = prevQty > 0
          ? (prevCost * prevQty + item.unitCost * newQty) / (prevQty + newQty)
          : item.unitCost;
        await db.execute('UPDATE products SET cost_price = ? WHERE id = ?', [ppp, item.productId]);
      }

      await db.execute(
        `INSERT INTO stock_movements
           (id, company_id, warehouse_id, product_id, variant_id, movement_type,
            reference_type, reference_id, quantity, balance_physical_after,
            balance_reserved_after, balance_available_after, unit_cost)
         VALUES (?,?,?,?,?,'INGRESO_COMPRA','PURCHASE',?,?,?,0,?,?)`,
        [uuid(), companyId, purchase.warehouseId, item.productId, item.variantId ?? null,
         purchaseId, item.quantityOrdered, newPhysical, newPhysical, item.unitCost]
      );

      await db.execute(
        'UPDATE purchase_items SET quantity_received = quantity_ordered WHERE purchase_id = ?',
        [purchaseId]
      );
    }

    const receivedAt = now();
    await db.execute(
      'UPDATE purchases SET status = ?, received_at = ?, updated_at = ? WHERE id = ?',
      ['RECEPCION_TOTAL', receivedAt, receivedAt, purchaseId]
    );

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
