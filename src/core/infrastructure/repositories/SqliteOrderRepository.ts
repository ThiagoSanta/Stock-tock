import { getDb, withTransaction, nextDocumentNumber, uuid, now } from '@/utils/db/database';
import { deductLotsFEFO } from '@/utils/db/lotDeduction';
import { Order, OrderStatus } from '@/core/domain/orders/types';
import { Sale } from '@/core/domain/sales/types';
import { IOrderRepository, CreateOrderDTO } from '@/core/application/ports/IOrderRepository';

export class SqliteOrderRepository implements IOrderRepository {

  async findById(orderId: string): Promise<Order | null> {
    const db = await getDb();
    const rows = await db.select<any[]>(
      `SELECT o.*, oi.id as item_id, oi.product_id, oi.variant_id,
              oi.product_name, oi.quantity_requested, oi.quantity_dispatched, oi.unit_price, oi.subtotal
       FROM orders o
       LEFT JOIN order_items oi ON oi.order_id = o.id
       WHERE o.id = ?`,
      [orderId]
    );
    if (!rows || rows.length === 0) return null;
    const r0 = rows[0];
    const order: Order = {
      id: r0.id,
      companyId: r0.company_id,
      warehouseId: r0.warehouse_id,
      orderNumber: r0.order_number,
      customerId: r0.customer_id ?? undefined,
      customerName: r0.customer_name,
      status: r0.status as OrderStatus,
      totalAmount: Number(r0.total_amount),
      notes: r0.notes ?? undefined,
      confirmedAt: r0.confirmed_at ?? undefined,
      dispatchedAt: r0.dispatched_at ?? undefined,
      createdAt: r0.created_at,
      updatedAt: r0.updated_at,
      items: [],
    };
    for (const r of rows) {
      if (r.item_id) {
        order.items.push({
          id: r.item_id,
          orderId,
          productId: r.product_id,
          variantId: r.variant_id ?? undefined,
          productName: r.product_name,
          quantityRequested: Number(r.quantity_requested),
          quantityDispatched: Number(r.quantity_dispatched || 0),
          unitPrice: Number(r.unit_price),
          subtotal: Number(r.subtotal),
        });
      }
    }
    return order;
  }

  async findOrders(companyId: string, status?: OrderStatus): Promise<Order[]> {
    const db = await getDb();
    const sql = status
      ? `SELECT o.*, oi.id as item_id, oi.product_id, oi.variant_id,
                oi.product_name, oi.quantity_requested, oi.quantity_dispatched, oi.unit_price, oi.subtotal
         FROM orders o
         LEFT JOIN order_items oi ON oi.order_id = o.id
         WHERE o.company_id = ? AND o.status = ?
         ORDER BY o.created_at DESC`
      : `SELECT o.*, oi.id as item_id, oi.product_id, oi.variant_id,
                oi.product_name, oi.quantity_requested, oi.quantity_dispatched, oi.unit_price, oi.subtotal
         FROM orders o
         LEFT JOIN order_items oi ON oi.order_id = o.id
         WHERE o.company_id = ?
         ORDER BY o.created_at DESC`;
    const rows = await db.select<any[]>(sql, status ? [companyId, status] : [companyId]);
    const map = new Map<string, Order>();
    for (const r of rows || []) {
      let o = map.get(r.id);
      if (!o) {
        o = {
          id: r.id,
          companyId: r.company_id,
          warehouseId: r.warehouse_id,
          orderNumber: r.order_number,
          customerId: r.customer_id ?? undefined,
          customerName: r.customer_name,
          status: r.status as OrderStatus,
          totalAmount: Number(r.total_amount),
          notes: r.notes ?? undefined,
          confirmedAt: r.confirmed_at ?? undefined,
          dispatchedAt: r.dispatched_at ?? undefined,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
          items: [],
        };
        map.set(r.id, o);
      }
      if (r.item_id) {
        o.items.push({
          id: r.item_id,
          orderId: r.id,
          productId: r.product_id,
          variantId: r.variant_id ?? undefined,
          productName: r.product_name,
          quantityRequested: Number(r.quantity_requested),
          quantityDispatched: Number(r.quantity_dispatched || 0),
          unitPrice: Number(r.unit_price),
          subtotal: Number(r.subtotal),
        });
      }
    }
    return Array.from(map.values());
  }

  async createOrder(dto: CreateOrderDTO): Promise<Order> {
    const id = await withTransaction(async (db) => {
      const newId = uuid();
      const orderNumber = await nextDocumentNumber(db, dto.companyId, 'ORDER', 'PED');
      const totalAmount = dto.items.reduce((s, i) => s + i.quantityRequested * i.unitPrice, 0);

      await db.execute(
        `INSERT INTO orders (id, company_id, warehouse_id, customer_id, customer_name, order_number,
           status, total_amount, notes)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [newId, dto.companyId, dto.warehouseId, dto.customerId ?? null, dto.customerName,
         orderNumber, 'BORRADOR', totalAmount, dto.notes ?? null]
      );

      for (const item of dto.items) {
        await db.execute(
          `INSERT INTO order_items (id, order_id, product_id, variant_id, product_name, quantity_requested, quantity_dispatched, unit_price, subtotal)
           VALUES (?,?,?,?,?,?,0,?,?)`,
          [uuid(), newId, item.productId, item.variantId ?? null, item.productName,
           item.quantityRequested, item.unitPrice, item.quantityRequested * item.unitPrice]
        );
      }
      return newId;
    });
    return (await this.findById(id))!;
  }

  async confirmOrder(orderId: string, companyId: string): Promise<Order> {
    await withTransaction(async (db) => {
      const orderRows = await db.select<any[]>(
        `SELECT o.*, oi.id as item_id, oi.product_id, oi.variant_id, oi.product_name, oi.quantity_requested
         FROM orders o
         LEFT JOIN order_items oi ON oi.order_id = o.id
         WHERE o.id = ?`,
        [orderId]
      );
      if (!orderRows || orderRows.length === 0) throw new Error('Pedido no encontrado.');
      const o0 = orderRows[0];
      if (o0.company_id !== companyId) throw new Error('El pedido no pertenece a esta empresa.');
      if (o0.status !== 'BORRADOR' && o0.status !== 'PRESUPUESTO') {
        throw new Error(`No se puede confirmar un pedido en estado ${o0.status}.`);
      }

      for (const item of orderRows) {
        if (!item.item_id) continue;
        const stockRows = await db.select<any[]>(
          `SELECT * FROM inventory_stock
           WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
           AND variant_id IS ?`,
          [companyId, o0.warehouse_id, item.product_id, item.variant_id ?? null]
        );
        const stock = stockRows[0];
        if (!stock) throw new Error(`Sin stock registrado para "${item.product_name}"`);
        const available = Number(stock.physical_stock) - Number(stock.reserved_stock);
        const reqQty = Number(item.quantity_requested);
        if (available < reqQty) {
          throw new Error(`Stock insuficiente para confirmar "${item.product_name}". Disponible: ${available}`);
        }
        await db.execute(
          'UPDATE inventory_stock SET reserved_stock = reserved_stock + ? WHERE id = ?',
          [reqQty, stock.id]
        );
      }

      await db.execute(
        'UPDATE orders SET status = ?, confirmed_at = ? WHERE id = ?',
        ['CONFIRMADO', now(), orderId]
      );
    });
    return (await this.findById(orderId))!;
  }

  async dispatchOrder(orderId: string, companyId: string): Promise<{ order: Order; sale: Sale }> {
    const result = await withTransaction(async (db) => {
      const orderRows = await db.select<any[]>(
        `SELECT o.*, oi.id as item_id, oi.product_id, oi.variant_id, oi.product_name,
                oi.quantity_requested, oi.unit_price
         FROM orders o
         LEFT JOIN order_items oi ON oi.order_id = o.id
         WHERE o.id = ?`,
        [orderId]
      );
      if (!orderRows || orderRows.length === 0) throw new Error('Pedido no encontrado.');
      const o0 = orderRows[0];
      if (o0.company_id !== companyId) throw new Error('El pedido no pertenece a esta empresa.');
      if (o0.status !== 'CONFIRMADO' && o0.status !== 'EN_PREPARACION') {
        throw new Error('El pedido debe estar confirmado para despacharse.');
      }

      const saleId = uuid();
      const saleNumber = await nextDocumentNumber(db, companyId, 'SALE', 'VTA');
      const createdAt = now();

      const shiftRows = await db.select<{ id: string }[]>(
        "SELECT id FROM cash_shifts WHERE company_id = ? AND status = 'ABIERTO' ORDER BY opened_at DESC LIMIT 1",
        [companyId]
      );
      const cashShiftId = shiftRows?.[0]?.id ?? null;

      let totalCost = 0;
      const itemCosts = new Map<string, number>();
      for (const item of orderRows) {
        if (!item.item_id) continue;
        const prodRows = await db.select<any[]>('SELECT cost_price FROM products WHERE id = ?', [item.product_id]);
        const costPrice = prodRows[0] ? Number(prodRows[0].cost_price || 0) : 0;
        itemCosts.set(item.item_id, costPrice);
        totalCost += costPrice * Number(item.quantity_requested);
      }

      await db.execute(
        `INSERT INTO sales (id, company_id, warehouse_id, sale_number, origin, order_id,
           customer_id, customer_name, total_amount, total_cost, payment_method, cash_shift_id, notes, created_at)
         VALUES (?,?,?,?,'PEDIDO_DESPACHADO',?,?,?,?,?,'TRANSFERENCIA',?,?,?)`,
        [saleId, companyId, o0.warehouse_id, saleNumber, orderId,
         o0.customer_id ?? null, o0.customer_name, Number(o0.total_amount), totalCost,
         cashShiftId, `Despacho de pedido ${o0.order_number}`, createdAt]
      );

      for (const item of orderRows) {
        if (!item.item_id) continue;
        const reqQty = Number(item.quantity_requested);
        const stockRows = await db.select<any[]>(
          `SELECT * FROM inventory_stock
           WHERE company_id = ? AND warehouse_id = ? AND product_id = ?
           AND variant_id IS ?`,
          [companyId, o0.warehouse_id, item.product_id, item.variant_id ?? null]
        );
        const stock = stockRows[0];
        if (!stock || Number(stock.physical_stock) < reqQty) {
          throw new Error(`Stock físico insuficiente para despachar "${item.product_name}".`);
        }

        const newPhysical = Number(stock.physical_stock) - reqQty;
        const newReserved = Math.max(0, Number(stock.reserved_stock) - reqQty);
        await db.execute(
          'UPDATE inventory_stock SET physical_stock = ?, reserved_stock = ? WHERE id = ?',
          [newPhysical, newReserved, stock.id]
        );

        await deductLotsFEFO(db, companyId, o0.warehouse_id, item.product_id, reqQty);

        const costPrice = itemCosts.get(item.item_id) ?? 0;

        await db.execute(
          `INSERT INTO sale_items (id, sale_id, product_id, variant_id, product_name, quantity, unit_price, historical_cost_price, subtotal)
           VALUES (?,?,?,?,?,?,?,?,?)`,
          [uuid(), saleId, item.product_id, item.variant_id ?? null, item.product_name,
           reqQty, Number(item.unit_price), costPrice, reqQty * Number(item.unit_price)]
        );

        await db.execute(
          `INSERT INTO stock_movements
             (id, company_id, warehouse_id, product_id, variant_id, movement_type, reference_type, reference_id,
              quantity, balance_physical_after, balance_reserved_after, balance_available_after, unit_cost, created_at)
           VALUES (?,?,?,?,?,'SALIDA_VENTA','SALE',?,?,?,?,?,?,?)`,
          [uuid(), companyId, o0.warehouse_id, item.product_id, item.variant_id ?? null, saleId,
           reqQty, newPhysical, newReserved, newPhysical - newReserved, costPrice, createdAt]
        );

        await db.execute(
          'UPDATE order_items SET quantity_dispatched = quantity_requested WHERE id = ?',
          [item.item_id]
        );
      }

      await db.execute(
        'UPDATE orders SET status = ?, dispatched_at = ? WHERE id = ?',
        ['DESPACHADO_TOTAL', createdAt, orderId]
      );

      return { saleId, saleNumber, totalCost, createdAt, o0 };
    });

    const updatedOrder = (await this.findById(orderId))!;
    const sale: Sale = {
      id: result.saleId,
      companyId,
      saleNumber: result.saleNumber,
      origin: 'PEDIDO_DESPACHADO',
      orderId: updatedOrder.id,
      customerId: result.o0.customer_id ?? undefined,
      customerName: result.o0.customer_name,
      items: [],
      totalAmount: Number(result.o0.total_amount),
      totalCost: result.totalCost,
      estimatedGrossMargin: Number(result.o0.total_amount) - result.totalCost,
      paymentMethod: 'TRANSFERENCIA',
      createdAt: result.createdAt,
    };
    return { order: updatedOrder, sale };
  }

  async cancelOrder(orderId: string, companyId: string): Promise<Order> {
    await withTransaction(async (db) => {
      const orderRows = await db.select<any[]>(
        `SELECT o.*, oi.id as item_id, oi.product_id, oi.variant_id, oi.quantity_requested
         FROM orders o
         LEFT JOIN order_items oi ON oi.order_id = o.id
         WHERE o.id = ?`,
        [orderId]
      );
      if (!orderRows || orderRows.length === 0) throw new Error('Pedido no encontrado.');
      const o0 = orderRows[0];
      if (o0.company_id !== companyId) throw new Error('El pedido no pertenece a esta empresa.');
      if (o0.status === 'DESPACHADO_TOTAL') {
        throw new Error('No se puede cancelar un pedido que ya fue despachado.');
      }
      if (o0.status === 'CANCELADO') {
        throw new Error('El pedido ya se encuentra cancelado.');
      }

      if (o0.status === 'CONFIRMADO' || o0.status === 'EN_PREPARACION') {
        for (const item of orderRows) {
          if (!item.item_id) continue;
          await db.execute(
            `UPDATE inventory_stock SET reserved_stock = MAX(0, reserved_stock - ?)
             WHERE company_id = ? AND warehouse_id = ? AND product_id = ? AND variant_id IS ?`,
            [Number(item.quantity_requested), companyId, o0.warehouse_id, item.product_id, item.variant_id ?? null]
          );
        }
      }

      await db.execute('UPDATE orders SET status = ? WHERE id = ?', ['CANCELADO', orderId]);
    });
    return (await this.findById(orderId))!;
  }
}
