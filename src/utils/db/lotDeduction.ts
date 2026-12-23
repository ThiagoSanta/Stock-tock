import type Database from '@tauri-apps/plugin-sql';

/**
 * Descuenta cantidad de los lotes activos de un producto en orden FEFO
 * (primero el que vence antes; sin vencimiento al final).
 * Debe ejecutarse dentro de una transacción activa (`withTransaction`).
 */
export async function deductLotsFEFO(
  db: Database,
  companyId: string,
  warehouseId: string,
  productId: string,
  quantityToDeduct: number
): Promise<void> {
  if (quantityToDeduct <= 0) return;

  const lots = await db.select<{ id: string; current_quantity: number }[]>(
    `SELECT id, current_quantity
     FROM stock_lots
     WHERE company_id = ? AND warehouse_id = ? AND product_id = ? AND current_quantity > 0
     ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date ASC, created_at ASC`,
    [companyId, warehouseId, productId]
  );

  let remaining = quantityToDeduct;
  for (const lot of lots || []) {
    if (remaining <= 0) break;
    const available = Number(lot.current_quantity || 0);
    if (available <= 0) continue;

    const take = Math.min(available, remaining);
    await db.execute(
      `UPDATE stock_lots
       SET current_quantity = current_quantity - ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
      [take, lot.id]
    );
    remaining -= take;
  }
}
