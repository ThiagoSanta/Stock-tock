import { getDb, uuid, now } from '@/utils/db/database';
import { IContactRepository } from '@/core/application/ports/IContactRepository';
import {
  Customer, CustomerWithMetrics,
  Supplier, SupplierWithMetrics
} from '@/core/domain/contacts/types';

export class SqliteContactRepository implements IContactRepository {

  async getCustomers(companyId: string): Promise<CustomerWithMetrics[]> {
    const db = await getDb();
    const customers = await db.select<any[]>(
      'SELECT * FROM customers WHERE company_id = ? ORDER BY created_at DESC',
      [companyId]
    );
    const sales = await db.select<any[]>(
      'SELECT customer_id, total_amount, payment_method, created_at FROM sales WHERE company_id = ? AND customer_id IS NOT NULL',
      [companyId]
    );
    const payments = await db.select<any[]>(
      'SELECT customer_id, amount FROM customer_payments WHERE company_id = ?',
      [companyId]
    );

    return (customers || []).map((c) => {
      const cSales = sales.filter((s) => s.customer_id === c.id);
      const cPayments = payments.filter((p) => p.customer_id === c.id);
      const totalSpent = cSales.reduce((a, s) => a + Number(s.total_amount || 0), 0);
      const totalCreditDebt = cSales
        .filter((s) => s.payment_method === 'CUENTA_CORRIENTE')
        .reduce((a, s) => a + Number(s.total_amount || 0), 0);
      const totalPaid = cPayments.reduce((a, p) => a + Number(p.amount || 0), 0);
      const lastPurchase = cSales.length > 0
        ? cSales.sort((a, b) => b.created_at.localeCompare(a.created_at))[0].created_at
        : undefined;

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
        totalOrdersCount: cSales.length,
        totalSpent,
        currentBalance: totalCreditDebt - totalPaid,
        totalCreditDebt,
        totalPaid,
        lastPurchaseDate: lastPurchase,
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
    await db.execute(
      `UPDATE customers SET
        name = COALESCE(?, name), tax_id = ?, email = ?, phone = ?,
        address = ?, notes = ?, active = COALESCE(?, active),
        credit_limit = COALESCE(?, credit_limit),
        price_list = COALESCE(?, price_list)
       WHERE id = ?`,
      [
        data.name ?? null, data.taxId ?? null, data.email ?? null,
        data.phone ?? null, data.address ?? null, data.notes ?? null,
        data.active !== undefined ? (data.active ? 1 : 0) : null,
        data.creditLimit ?? null, data.priceList ?? null, id,
      ]
    );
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
    const db = await getDb();
    await db.execute(
      `INSERT INTO customer_payments (id, company_id, customer_id, amount, payment_method, notes)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [uuid(), companyId, customerId, amount, method, notes ?? null]
    );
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
    const suppliers = await db.select<any[]>(
      'SELECT * FROM suppliers WHERE company_id = ? ORDER BY created_at DESC',
      [companyId]
    );
    const purchases = await db.select<any[]>(
      'SELECT supplier_id, total_amount, created_at FROM purchases WHERE company_id = ?',
      [companyId]
    );
    const payments = await db.select<any[]>(
      'SELECT supplier_id, amount FROM supplier_payments WHERE company_id = ?',
      [companyId]
    );

    return (suppliers || []).map((s) => {
      const sPurchases = purchases.filter((p) => p.supplier_id === s.id);
      const sPayments = payments.filter((p) => p.supplier_id === s.id);
      const totalDebt = sPurchases.reduce((a, p) => a + Number(p.total_amount || 0), 0);
      const totalPaid = sPayments.reduce((a, p) => a + Number(p.amount || 0), 0);
      const lastOrder = sPurchases.length > 0
        ? sPurchases.sort((a, b) => b.created_at.localeCompare(a.created_at))[0].created_at
        : undefined;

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
        totalPurchasesCount: sPurchases.length,
        totalSpent: totalDebt,
        totalDebt,
        totalPaid,
        currentBalance: totalDebt - totalPaid,
        lastPurchaseDate: lastOrder,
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
    await db.execute(
      `UPDATE suppliers SET
        name = COALESCE(?, name), tax_id = ?, contact_name = ?, email = ?, phone = ?,
        address = ?, notes = ?, active = COALESCE(?, active)
       WHERE id = ?`,
      [
        data.name ?? null, data.taxId ?? null, data.contactName ?? null,
        data.email ?? null, data.phone ?? null, data.address ?? null,
        data.notes ?? null,
        data.active !== undefined ? (data.active ? 1 : 0) : null, id,
      ]
    );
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
    const db = await getDb();
    const orderNum = `PAG-${Date.now()}`;
    await db.execute(
      `INSERT INTO supplier_payments (id, company_id, supplier_id, payment_order_number, amount, payment_method, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [uuid(), companyId, supplierId, orderNum, amount, method, notes ?? null]
    );
  }

  async getSupplierPayments(companyId: string, supplierId: string): Promise<any[]> {
    const db = await getDb();
    return db.select(
      'SELECT * FROM supplier_payments WHERE company_id = ? AND supplier_id = ? ORDER BY created_at DESC',
      [companyId, supplierId]
    );
  }
}
