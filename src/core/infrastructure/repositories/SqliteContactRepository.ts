import { getDb, withTransaction, nextDocumentNumber, uuid, now } from '@/utils/db/database';
import { IContactRepository } from '@/core/application/ports/IContactRepository';
import {
  Customer, CustomerWithMetrics,
  Supplier, SupplierWithMetrics
} from '@/core/domain/contacts/types';

export class SqliteContactRepository implements IContactRepository {

  async getCustomers(companyId: string): Promise<CustomerWithMetrics[]> {
    const db = await getDb();
    const [customers, salesAgg, returnsAgg, paymentsAgg] = await Promise.all([
      db.select<any[]>(
        'SELECT * FROM customers WHERE company_id = ? ORDER BY created_at DESC',
        [companyId]
      ),
      db.select<any[]>(
        `SELECT customer_id,
                COUNT(*) as orders_count,
                COALESCE(SUM(total_amount), 0) as total_spent,
                COALESCE(SUM(CASE WHEN payment_method = 'CUENTA_CORRIENTE' THEN total_amount ELSE 0 END), 0) as credit_debt,
                MAX(created_at) as last_purchase
         FROM sales
         WHERE company_id = ? AND customer_id IS NOT NULL
         GROUP BY customer_id`,
        [companyId]
      ),
      db.select<any[]>(
        `SELECT s.customer_id, COALESCE(SUM(sr.total_refund), 0) as credit_refunds
         FROM sale_returns sr
         JOIN sales s ON s.id = sr.sale_id
         WHERE sr.company_id = ? AND s.customer_id IS NOT NULL AND s.payment_method = 'CUENTA_CORRIENTE'
         GROUP BY s.customer_id`,
        [companyId]
      ),
      db.select<any[]>(
        `SELECT customer_id, COALESCE(SUM(amount), 0) as total_paid
         FROM customer_payments
         WHERE company_id = ?
         GROUP BY customer_id`,
        [companyId]
      ),
    ]);

    const salesMap = new Map((salesAgg || []).map((r) => [r.customer_id, r]));
    const refundsMap = new Map((returnsAgg || []).map((r) => [r.customer_id, Number(r.credit_refunds || 0)]));
    const paymentsMap = new Map((paymentsAgg || []).map((r) => [r.customer_id, Number(r.total_paid || 0)]));

    return (customers || []).map((c) => {
      const sAgg = salesMap.get(c.id);
      const totalSpent = Number(sAgg?.total_spent || 0);
      const grossCreditDebt = Number(sAgg?.credit_debt || 0);
      const creditRefunds = refundsMap.get(c.id) || 0;
      const totalCreditDebt = Math.max(0, grossCreditDebt - creditRefunds);
      const totalPaid = paymentsMap.get(c.id) || 0;

      return {
        id: c.id,
        companyId: c.company_id,
        name: c.name,
        taxId: c.tax_id ?? undefined,
        email: c.email ?? undefined,
        phone: c.phone ?? undefined,
        address: c.address ?? undefined,
        notes: c.notes ?? undefined,
        creditLimit: Number(c.credit_limit || 0),
        priceList: (c.price_list ?? 'MINORISTA') as Customer['priceList'],
        active: c.active === 1,
        createdAt: c.created_at,
        totalOrdersCount: Number(sAgg?.orders_count || 0),
        totalSpent,
        currentBalance: totalCreditDebt - totalPaid,
        totalCreditDebt,
        totalPaid,
        lastPurchaseDate: sAgg?.last_purchase ?? undefined,
      };
    });
  }

  async createCustomer(customer: Omit<Customer, 'id' | 'createdAt'>): Promise<Customer> {
    const db = await getDb();
    const id = uuid();
    const createdAt = now();
    await db.execute(
      `INSERT INTO customers (id, company_id, name, tax_id, email, phone, address, notes, credit_limit, price_list, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, customer.companyId, customer.name, customer.taxId ?? null,
        customer.email ?? null, customer.phone ?? null, customer.address ?? null,
        customer.notes ?? null, customer.creditLimit ?? 0,
        customer.priceList ?? 'MINORISTA', customer.active ? 1 : 0, createdAt,
      ]
    );
    return { id, createdAt, ...customer };
  }

  async updateCustomer(id: string, data: Partial<Customer>): Promise<Customer> {
    const db = await getDb();
    const fields: string[] = [];
    const values: any[] = [];

    if (data.name !== undefined) { fields.push('name = ?'); values.push(data.name); }
    if ('taxId' in data) { fields.push('tax_id = ?'); values.push(data.taxId ?? null); }
    if ('email' in data) { fields.push('email = ?'); values.push(data.email ?? null); }
    if ('phone' in data) { fields.push('phone = ?'); values.push(data.phone ?? null); }
    if ('address' in data) { fields.push('address = ?'); values.push(data.address ?? null); }
    if ('notes' in data) { fields.push('notes = ?'); values.push(data.notes ?? null); }
    if (data.active !== undefined) { fields.push('active = ?'); values.push(data.active ? 1 : 0); }
    if (data.creditLimit !== undefined) { fields.push('credit_limit = ?'); values.push(data.creditLimit); }
    if (data.priceList !== undefined) { fields.push('price_list = ?'); values.push(data.priceList); }

    if (fields.length > 0) {
      values.push(id);
      await db.execute(`UPDATE customers SET ${fields.join(', ')} WHERE id = ?`, values);
    }

    const rows = await db.select<any[]>('SELECT * FROM customers WHERE id = ?', [id]);
    const r = rows[0];
    return {
      id: r.id, companyId: r.company_id, name: r.name, taxId: r.tax_id ?? undefined,
      email: r.email ?? undefined, phone: r.phone ?? undefined, address: r.address ?? undefined,
      notes: r.notes ?? undefined,
      creditLimit: Number(r.credit_limit || 0),
      priceList: (r.price_list ?? 'MINORISTA') as Customer['priceList'],
      active: r.active === 1, createdAt: r.created_at,
    };
  }

  async toggleCustomerStatus(id: string, active: boolean): Promise<void> {
    const db = await getDb();
    await db.execute('UPDATE customers SET active = ? WHERE id = ?', [active ? 1 : 0, id]);
  }

  async createCustomerPayment(
    companyId: string,
    customerId: string,
    amount: number,
    method: string,
    notes?: string
  ): Promise<void> {
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('El monto del cobro debe ser mayor a 0.');
    }
    await withTransaction(async (db) => {
      const receiptNumber = await nextDocumentNumber(db, companyId, 'CUSTOMER_RECEIPT', 'REC');
      await db.execute(
        `INSERT INTO customer_payments (id, company_id, customer_id, amount, payment_method, receipt_number, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuid(), companyId, customerId, amount, method, receiptNumber, notes ?? null, now()]
      );
    });
  }

  async getCustomerPayments(companyId: string, customerId: string): Promise<any[]> {
    const db = await getDb();
    return db.select(
      'SELECT * FROM customer_payments WHERE company_id = ? AND customer_id = ? ORDER BY created_at DESC',
      [companyId, customerId]
    );
  }

  async getSuppliers(companyId: string): Promise<SupplierWithMetrics[]> {
    const db = await getDb();
    const [suppliers, purchasesAgg, paymentsAgg] = await Promise.all([
      db.select<any[]>(
        'SELECT * FROM suppliers WHERE company_id = ? ORDER BY created_at DESC',
        [companyId]
      ),
      db.select<any[]>(
        `SELECT supplier_id,
                COUNT(*) as purchases_count,
                COALESCE(SUM(CASE WHEN status = 'RECEPCION_TOTAL' THEN total_amount ELSE 0 END), 0) as total_debt,
                MAX(created_at) as last_order
         FROM purchases
         WHERE company_id = ? AND supplier_id IS NOT NULL AND status != 'CANCELADA'
         GROUP BY supplier_id`,
        [companyId]
      ),
      db.select<any[]>(
        `SELECT supplier_id, COALESCE(SUM(amount), 0) as total_paid
         FROM supplier_payments
         WHERE company_id = ?
         GROUP BY supplier_id`,
        [companyId]
      ),
    ]);

    const purchMap = new Map((purchasesAgg || []).map((r) => [r.supplier_id, r]));
    const payMap = new Map((paymentsAgg || []).map((r) => [r.supplier_id, Number(r.total_paid || 0)]));

    return (suppliers || []).map((s) => {
      const pAgg = purchMap.get(s.id);
      const totalDebt = Number(pAgg?.total_debt || 0);
      const totalPaid = payMap.get(s.id) || 0;

      return {
        id: s.id,
        companyId: s.company_id,
        name: s.name,
        taxId: s.tax_id ?? undefined,
        contactName: s.contact_name ?? undefined,
        email: s.email ?? undefined,
        phone: s.phone ?? undefined,
        address: s.address ?? undefined,
        notes: s.notes ?? undefined,
        active: s.active === 1,
        createdAt: s.created_at,
        totalPurchasesCount: Number(pAgg?.purchases_count || 0),
        totalSpent: totalDebt,
        totalDebt,
        totalPaid,
        currentBalance: totalDebt - totalPaid,
        lastPurchaseDate: pAgg?.last_order ?? undefined,
      };
    });
  }

  async createSupplier(supplier: Omit<Supplier, 'id' | 'createdAt'>): Promise<Supplier> {
    const db = await getDb();
    const id = uuid();
    const createdAt = now();
    await db.execute(
      `INSERT INTO suppliers (id, company_id, name, tax_id, contact_name, email, phone, address, notes, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, supplier.companyId, supplier.name, supplier.taxId ?? null,
        supplier.contactName ?? null, supplier.email ?? null,
        supplier.phone ?? null, supplier.address ?? null, supplier.notes ?? null,
        supplier.active ? 1 : 0, createdAt,
      ]
    );
    return { id, createdAt, ...supplier };
  }

  async updateSupplier(id: string, data: Partial<Supplier>): Promise<Supplier> {
    const db = await getDb();
    const fields: string[] = [];
    const values: any[] = [];

    if (data.name !== undefined) { fields.push('name = ?'); values.push(data.name); }
    if ('taxId' in data) { fields.push('tax_id = ?'); values.push(data.taxId ?? null); }
    if ('contactName' in data) { fields.push('contact_name = ?'); values.push(data.contactName ?? null); }
    if ('email' in data) { fields.push('email = ?'); values.push(data.email ?? null); }
    if ('phone' in data) { fields.push('phone = ?'); values.push(data.phone ?? null); }
    if ('address' in data) { fields.push('address = ?'); values.push(data.address ?? null); }
    if ('notes' in data) { fields.push('notes = ?'); values.push(data.notes ?? null); }
    if (data.active !== undefined) { fields.push('active = ?'); values.push(data.active ? 1 : 0); }

    if (fields.length > 0) {
      values.push(id);
      await db.execute(`UPDATE suppliers SET ${fields.join(', ')} WHERE id = ?`, values);
    }

    const rows = await db.select<any[]>('SELECT * FROM suppliers WHERE id = ?', [id]);
    const r = rows[0];
    return {
      id: r.id, companyId: r.company_id, name: r.name, taxId: r.tax_id ?? undefined,
      contactName: r.contact_name ?? undefined, email: r.email ?? undefined,
      phone: r.phone ?? undefined, address: r.address ?? undefined,
      notes: r.notes ?? undefined, active: r.active === 1, createdAt: r.created_at,
    };
  }

  async toggleSupplierStatus(id: string, active: boolean): Promise<void> {
    const db = await getDb();
    await db.execute('UPDATE suppliers SET active = ? WHERE id = ?', [active ? 1 : 0, id]);
  }

  async createSupplierPayment(
    companyId: string,
    supplierId: string,
    amount: number,
    method: string,
    notes?: string
  ): Promise<void> {
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('El monto del pago debe ser mayor a 0.');
    }
    await withTransaction(async (db) => {
      const orderNum = await nextDocumentNumber(db, companyId, 'SUPPLIER_PAYMENT', 'PAG');
      await db.execute(
        `INSERT INTO supplier_payments (id, company_id, supplier_id, payment_order_number, amount, payment_method, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuid(), companyId, supplierId, orderNum, amount, method, notes ?? null, now()]
      );
    });
  }

  async getSupplierPayments(companyId: string, supplierId: string): Promise<any[]> {
    const db = await getDb();
    return db.select(
      'SELECT * FROM supplier_payments WHERE company_id = ? AND supplier_id = ? ORDER BY created_at DESC',
      [companyId, supplierId]
    );
  }
}
