import React, { useState, useEffect } from 'react';
import { X, CheckCircle2, Truck, XCircle, AlertCircle, AlertTriangle } from 'lucide-react';
import { Order } from '@/core/domain/orders/types';
import { getDb, withTransaction } from '@/utils/db/database';

interface OrderDetailModalProps {
  order: Order | null;
  onClose: () => void;
  onConfirm: (orderId: string) => Promise<void>;
  onDispatch: (orderId: string) => Promise<void>;
  onCancel: (orderId: string) => Promise<void>;
}

export function OrderDetailModal({
  order,
  onClose,
  onConfirm,
  onDispatch,
  onCancel,
}: OrderDetailModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [priceChanges, setPriceChanges] = useState<Array<{
    itemId: string;
    productName: string;
    oldPrice: number;
    newPrice: number;
    qty: number;
  }>>([]);
  const [priceMode, setPriceMode] = useState<'KEEP' | 'UPDATE'>('KEEP');

  useEffect(() => {
    setPriceChanges([]);
    setPriceMode('KEEP');
    if (!order || (order.status !== 'BORRADOR' && order.status !== 'PRESUPUESTO') || order.items.length === 0) {
      return;
    }
    (async () => {
      try {
        const db = await getDb();
        const ids = Array.from(new Set(order.items.map((it) => it.productId)));
        const placeholders = ids.map(() => '?').join(',');
        const rows = await db.select<{ id: string; sale_price: number }[]>(
          `SELECT id, sale_price FROM products WHERE id IN (${placeholders})`,
          ids
        );
        const priceMap = new Map((rows || []).map((r) => [r.id, Number(r.sale_price || 0)]));
        const diffs: typeof priceChanges = [];
        for (const it of order.items) {
          const current = priceMap.get(it.productId);
          if (current !== undefined && Math.abs(current - it.unitPrice) > 0.001) {
            diffs.push({
              itemId: it.id,
              productName: it.productName,
              oldPrice: it.unitPrice,
              newPrice: current,
              qty: it.quantityRequested,
            });
          }
        }
        setPriceChanges(diffs);
      } catch {
        // Silencioso
      }
    })();
  }, [order]);

  if (!order) return null;

  const handleAction = async (actionFn: (id: string) => Promise<void>) => {
    setLoading(true);
    setError(null);
    try {
      if (actionFn === onConfirm && priceChanges.length > 0 && priceMode === 'UPDATE') {
        await withTransaction(async (db) => {
          for (const ch of priceChanges) {
            await db.execute(
              'UPDATE order_items SET unit_price = ?, subtotal = ? WHERE id = ?',
              [ch.newPrice, ch.newPrice * ch.qty, ch.itemId]
            );
          }
          const sumRows = await db.select<{ total: number }[]>(
            'SELECT COALESCE(SUM(subtotal), 0) as total FROM order_items WHERE order_id = ?',
            [order.id]
          );
          const newTotal = Number(sumRows?.[0]?.total ?? order.totalAmount);
          await db.execute('UPDATE orders SET total_amount = ? WHERE id = ?', [newTotal, order.id]);
        });
      }
      await actionFn(order.id);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error al procesar la acción.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs">
      <div className="w-full max-w-xl rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 shadow-xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="h-12 px-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 border border-zinc-200 dark:border-zinc-800">
              {order.orderNumber}
            </span>
            <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 uppercase tracking-wider">
              Detalle del Pedido
            </h3>
          </div>
          <button
            onClick={onClose}
            className="text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 space-y-3 overflow-y-auto max-h-[80vh]">
          {error && (
            <div className="p-2.5 rounded bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800/70 text-rose-800 dark:text-rose-300 text-xs flex items-center gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Info Card */}
          <div className="grid grid-cols-2 gap-3 p-3 rounded bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-xs">
            <div>
              <span className="text-[10px] text-zinc-500 dark:text-zinc-400 uppercase block font-semibold">Cliente</span>
              <span className="font-medium text-zinc-900 dark:text-zinc-100">{order.customerName}</span>
            </div>
            <div>
              <span className="text-[10px] text-zinc-500 dark:text-zinc-400 uppercase block font-semibold">Fecha de Emisión</span>
              <span className="font-mono text-zinc-700 dark:text-zinc-300">
                {new Date(order.createdAt).toLocaleString('es-AR')}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-zinc-500 dark:text-zinc-400 uppercase block font-semibold">Estado Actual</span>
              <span className="font-medium text-zinc-900 dark:text-zinc-100">{order.status}</span>
            </div>
            <div>
              <span className="text-[10px] text-zinc-500 dark:text-zinc-400 uppercase block font-semibold">Monto Total</span>
              <span className="font-mono font-bold text-zinc-900 dark:text-zinc-100">
                ${order.totalAmount.toLocaleString('es-AR', { minimumFractionDigits: 2 })}
              </span>
            </div>
          </div>

          {/* Aviso si hubo cambios de precio desde que se creó el pedido/remito en pausa */}
          {priceChanges.length > 0 && (
            <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800/70 text-xs space-y-2">
              <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
                <div>
                  <p className="font-bold">Se detectaron cambios de precio en productos de este pedido:</p>
                  <ul className="list-disc pl-4 mt-1 font-mono text-[11px]">
                    {priceChanges.map((ch) => (
                      <li key={ch.itemId}>
                        {ch.productName}: ${ch.oldPrice.toLocaleString('es-AR')} → ${ch.newPrice.toLocaleString('es-AR')}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setPriceMode('UPDATE')}
                  className={`h-7 px-2.5 rounded border text-[11px] font-bold cursor-pointer ${
                    priceMode === 'UPDATE'
                      ? 'bg-zinc-900 text-white border-zinc-900 dark:bg-amber-400 dark:text-zinc-950'
                      : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700'
                  }`}
                >
                  Cobrar con precio nuevo
                </button>
                <button
                  type="button"
                  onClick={() => setPriceMode('KEEP')}
                  className={`h-7 px-2.5 rounded border text-[11px] font-bold cursor-pointer ${
                    priceMode === 'KEEP'
                      ? 'bg-zinc-900 text-white border-zinc-900 dark:bg-amber-400 dark:text-zinc-950'
                      : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700'
                  }`}
                >
                  Mantener precio original
                </button>
              </div>
            </div>
          )}

          {/* Items Table */}
          <div className="space-y-1.5">
            <span className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400 uppercase tracking-wider block">
              Ítems del Pedido ({order.items.length})
            </span>
            <div className="rounded border border-zinc-200 dark:border-zinc-800 overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-zinc-50 dark:bg-zinc-950 border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400 text-[10px] uppercase font-semibold">
                  <tr>
                    <th className="py-2 px-3">Producto</th>
                    <th className="py-2 px-3 text-center">Cant. Solicitada</th>
                    <th className="py-2 px-3 text-right">Precio Unit.</th>
                    <th className="py-2 px-3 text-right">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {order.items.map((it) => (
                    <tr key={it.id}>
                      <td className="py-2 px-3 font-medium text-zinc-900 dark:text-zinc-100">{it.productName}</td>
                      <td className="py-2 px-3 text-center font-mono text-zinc-700 dark:text-zinc-300">
                        {it.quantityRequested} un.
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-zinc-600 dark:text-zinc-400">
                        ${it.unitPrice.toFixed(2)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-zinc-900 dark:text-zinc-100">
                        ${it.subtotal.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Action Buttons based on status */}
          <div className="flex items-center justify-between pt-3 border-t border-zinc-100 dark:border-zinc-800">
            {order.status !== 'CANCELADO' && order.status !== 'DESPACHADO_TOTAL' ? (
              <button
                type="button"
                onClick={() => handleAction(onCancel)}
                disabled={loading}
                className="h-8 px-3 rounded bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70 text-xs font-medium transition-colors flex items-center gap-1 cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>Cancelar Pedido</span>
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-8 px-3 rounded bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-xs font-medium text-zinc-700 dark:text-zinc-300 transition-colors cursor-pointer"
              >
                Cerrar
              </button>

              {order.status === 'BORRADOR' && (
                <button
                  type="button"
                  onClick={() => handleAction(onConfirm)}
                  disabled={loading}
                  className="h-8 px-4 rounded bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Confirmar y Reservar Stock</span>
                </button>
              )}

              {order.status === 'CONFIRMADO' && (
                <button
                  type="button"
                  onClick={() => handleAction(onDispatch)}
                  disabled={loading}
                  className="h-8 px-4 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Truck className="w-3.5 h-3.5" />
                  <span>Despachar y Descontar Stock</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
