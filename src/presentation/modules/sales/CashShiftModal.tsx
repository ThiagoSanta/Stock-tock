import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  Calculator,
  Banknote,
  ArrowRightLeft,
  CreditCard,
  Printer,
  CheckCircle2,
  AlertTriangle,
  Building2,
  Calendar,
  ArrowDownRight,
  ArrowUpRight,
  Loader2,
  Clock,
} from 'lucide-react';
import { SaleWithDetails } from '@/core/application/ports/ISaleRepository';
import { getDb, uuid } from '@/utils/db/database';
import { CashShift } from './CashShiftOpenModal';
import { AuditService } from '@/core/application/services/AuditService';
import { useUserRole } from '@/utils/security/UserRoleContext';

interface CashShiftModalProps {
  isOpen: boolean;
  onClose: () => void;
  sales: SaleWithDetails[];
  companyId: string;
  companyName: string;
  activeShift?: CashShift | null;
  onShiftClosed?: () => void;
}

export function CashShiftModal({
  isOpen,
  onClose,
  sales,
  companyId,
  companyName,
  activeShift,
  onShiftClosed,
}: CashShiftModalProps) {
  const formatLocalDate = (d: Date = new Date()) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const { currentUser } = useUserRole();
  const todayStr = formatLocalDate();
  const [selectedDate, setSelectedDate] = useState(todayStr);
  const [initialCashInput, setInitialCashInput] = useState<string>(
    activeShift ? activeShift.initialCash.toString() : '0'
  );
  const [countedCash, setCountedCash] = useState<string>('');
  const [closingNotes, setClosingNotes] = useState('');
  const [closingShift, setClosingShift] = useState(false);
  const [shiftClosedSuccess, setShiftClosedSuccess] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [shiftSales, setShiftSales] = useState<SaleWithDetails[] | null>(null);
  const [cashReturnsTotal, setCashReturnsTotal] = useState<number>(0);

  // Movimientos de tesorería del día
  const [cashMovements, setCashMovements] = useState<
    Array<{
      id: string;
      movement_type: string;
      category: string;
      amount: number;
      description: string;
      responsible_name?: string;
    }>
  >([]);

  // Cobranzas a cuenta corriente en efectivo
  const [cashPayments, setCashPayments] = useState<
    Array<{
      id: string;
      amount: number;
      receipt_number: string;
    }>
  >([]);

  useEffect(() => {
    if (activeShift) {
      setInitialCashInput(activeShift.initialCash.toString());
    }
  }, [activeShift]);

  // Cargar movimientos manuales, cobranzas, devoluciones y ventas del turno o día
  useEffect(() => {
    if (!isOpen || !companyId) return;

    let isMounted = true;
    async function loadDayMovements() {
      try {
        const db = await getDb();

        // 1. Egresos e ingresos manuales
        const movs = activeShift
          ? await db.select<any[]>(
              `SELECT id, movement_type, type, category, amount, description, concept, responsible_name, created_at, cash_shift_id
               FROM cash_movements
               WHERE company_id = ? AND (cash_shift_id = ? OR (cash_shift_id IS NULL AND created_at >= ?))`,
              [companyId, activeShift.id, activeShift.openedAt]
            )
          : await db.select<any[]>(
              `SELECT id, movement_type, type, category, amount, description, concept, responsible_name, created_at
               FROM cash_movements WHERE company_id = ?`,
              [companyId]
            );

        const filteredMovs = activeShift
          ? movs || []
          : (movs || []).filter((m: any) => {
              try {
                return formatLocalDate(new Date(m.created_at)) === selectedDate;
              } catch {
                return String(m.created_at || '').slice(0, 10) === selectedDate;
              }
            });

        // 2. Cobranzas en efectivo de clientes
        const pays = await db.select<any[]>(
          `SELECT id, amount, payment_method, receipt_number, created_at
           FROM customer_payments WHERE company_id = ? AND payment_method = 'EFECTIVO'`,
          [companyId]
        );

        const filteredPays = (pays || []).filter((p: any) => {
          if (activeShift) {
            return String(p.created_at || '') >= activeShift.openedAt;
          }
          try {
            return formatLocalDate(new Date(p.created_at)) === selectedDate;
          } catch {
            return String(p.created_at || '').slice(0, 10) === selectedDate;
          }
        });

        // 3. Devoluciones en efectivo
        const returnsRows = activeShift
          ? await db.select<any[]>(
              `SELECT id, total_refund, refund_method, created_at
               FROM sale_returns
               WHERE company_id = ? AND (cash_shift_id = ? OR (cash_shift_id IS NULL AND created_at >= ?))`,
              [companyId, activeShift.id, activeShift.openedAt]
            )
          : await db.select<any[]>(
              `SELECT id, total_refund, refund_method, created_at
               FROM sale_returns WHERE company_id = ?`,
              [companyId]
            );

        const filteredReturns = activeShift
          ? returnsRows || []
          : (returnsRows || []).filter((r: any) => {
              try {
                return formatLocalDate(new Date(r.created_at)) === selectedDate;
              } catch {
                return String(r.created_at || '').slice(0, 10) === selectedDate;
              }
            });

        const cashRet = filteredReturns
          .filter((r: any) => (r.refund_method || 'EFECTIVO') === 'EFECTIVO')
          .reduce((acc: number, r: any) => acc + Number(r.total_refund || 0), 0);

        // 4. Si hay turno abierto, filtrar ventas por cash_shift_id o desde openedAt
        let scopedSales: SaleWithDetails[] | null = null;
        if (activeShift) {
          const shiftSaleRows = await db.select<{ id: string }[]>(
            `SELECT id FROM sales
             WHERE company_id = ? AND (cash_shift_id = ? OR (cash_shift_id IS NULL AND created_at >= ?))`,
            [companyId, activeShift.id, activeShift.openedAt]
          );
          const idSet = new Set((shiftSaleRows || []).map((r) => r.id));
          scopedSales = sales.filter((s) => idSet.has(s.id));
        }

        if (isMounted) {
          setCashReturnsTotal(cashRet);
          setShiftSales(scopedSales);
          setCashMovements(
            filteredMovs.map((m: any) => ({
              id: m.id,
              movement_type: m.movement_type || m.type || 'EGRESO',
              category: m.category || 'VARIOS',
              amount: Number(m.amount || 0),
              description: m.description || m.concept || '',
              responsible_name: m.responsible_name ?? undefined,
            }))
          );
          setCashPayments(
            filteredPays.map((p: any) => ({
              id: p.id,
              amount: Number(p.amount || 0),
              receipt_number: p.receipt_number || `REC-${String(p.id).slice(0, 6)}`,
            }))
          );
        }
      } catch (err) {
        console.error('Error cargando movimientos de caja:', err);
      }
    }

    loadDayMovements();
    return () => {
      isMounted = false;
    };
  }, [isOpen, companyId, selectedDate, activeShift, sales]);

  if (!isOpen) return null;

  // Ventas del turno activo (si está abierto) o del día seleccionado
  const dailySales =
    activeShift && shiftSales !== null
      ? shiftSales
      : sales.filter((s) => {
          try {
            return formatLocalDate(new Date(s.createdAt)) === selectedDate;
          } catch {
            return s.createdAt.slice(0, 10) === selectedDate;
          }
        });

  // Totales por medio de pago de ventas de mostrador
  const cashSalesTotal = dailySales
    .filter((s) => s.paymentMethod === 'EFECTIVO')
    .reduce((acc, s) => acc + s.totalAmount, 0);

  const transferTotal = dailySales
    .filter((s) => s.paymentMethod === 'TRANSFERENCIA')
    .reduce((acc, s) => acc + s.totalAmount, 0);

  const debitTotal = dailySales
    .filter((s) => s.paymentMethod === 'TARJETA_DEBITO')
    .reduce((acc, s) => acc + s.totalAmount, 0);

  const creditTotal = dailySales
    .filter((s) => s.paymentMethod === 'TARJETA_CREDITO')
    .reduce((acc, s) => acc + s.totalAmount, 0);

  const totalBilledSales = dailySales.reduce((acc, s) => acc + s.totalAmount, 0);

  // Totales de tesorería manual
  const manualIncomes = cashMovements
    .filter((m) => m.movement_type === 'INGRESO')
    .reduce((acc, m) => acc + m.amount, 0);

  const manualExpenses = cashMovements
    .filter((m) => m.movement_type === 'EGRESO')
    .reduce((acc, m) => acc + m.amount, 0);

  const cashPaymentsTotal = cashPayments.reduce((acc, p) => acc + p.amount, 0);

  const numInitialCash = activeShift ? activeShift.initialCash : (parseFloat(initialCashInput) || 0);

  // Efectivo teórico en cajón = Fondo + Ventas Efectivo + Cobranzas Efectivo + Aportes - Gastos - Devoluciones Efectivo
  const expectedCashInDrawer =
    numInitialCash + cashSalesTotal + cashPaymentsTotal + manualIncomes - manualExpenses - cashReturnsTotal;

  const numCountedCash = parseFloat(countedCash) || 0;
  const cashDifference = countedCash !== '' ? numCountedCash - expectedCashInDrawer : 0;

  const handlePrint = () => {
    window.print();
  };

  // Confirmar y asentar cierre formal en la base de datos
  const handleConfirmCloseShift = async () => {
    setClosingShift(true);
    setCloseError(null);
    try {
      const db = await getDb();
      const closedAt = new Date().toISOString();

      if (activeShift) {
        // Actualizar turno existente
        await db.execute(
          `UPDATE cash_shifts
           SET status = 'CERRADO',
               initial_cash = ?,
               opening_balance = ?,
               counted_cash = ?,
               counted_balance = ?,
               expected_cash = ?,
               expected_balance = ?,
               cash_difference = ?,
               notes = ?,
               closed_at = ?
           WHERE id = ?`,
          [
            numInitialCash,
            numInitialCash,
            numCountedCash,
            numCountedCash,
            expectedCashInDrawer,
            expectedCashInDrawer,
            cashDifference,
            closingNotes.trim() || activeShift.notes || null,
            closedAt,
            activeShift.id,
          ]
        );
      } else {
        // Asentar cierre diario nuevo
        await db.execute(
          `INSERT INTO cash_shifts
             (id, company_id, shift_type, cashier_name, initial_cash, opening_balance,
              counted_cash, counted_balance, expected_cash, expected_balance, cash_difference,
              status, notes, opened_at, closed_at)
           VALUES (?, ?, 'TURNO_UNICO', ?, ?, ?, ?, ?, ?, ?, ?, 'CERRADO', ?, ?, ?)`,
          [
            uuid(),
            companyId,
            currentUser.name,
            numInitialCash,
            numInitialCash,
            numCountedCash,
            numCountedCash,
            expectedCashInDrawer,
            expectedCashInDrawer,
            cashDifference,
            closingNotes.trim() || null,
            closedAt,
            closedAt,
          ]
        );
      }

      AuditService.logAction({
        companyId,
        userName: currentUser.name,
        userRole: currentUser.role,
        module: 'CAJA',
        action: 'CIERRE_TURNO_CAJA',
        entityId: activeShift?.id,
        details: `Esperado: $${expectedCashInDrawer.toFixed(2)}, Contado: $${numCountedCash.toFixed(2)}, Diferencia: $${cashDifference.toFixed(2)}`,
      }).catch(() => {});

      setShiftClosedSuccess(true);
      if (onShiftClosed) onShiftClosed();
    } catch (err: any) {
      console.error('Error al asentar arqueo de caja:', err);
      setCloseError(err?.message || 'Error guardando el arqueo de caja.');
    } finally {
      setClosingShift(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cash-shift-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-zinc-950/70 backdrop-blur-xs overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl bg-white dark:bg-zinc-900 rounded-xl border border-zinc-300 dark:border-zinc-700 shadow-2xl overflow-hidden flex flex-col max-h-[95vh] animate-in fade-in zoom-in-95 duration-150 font-sans"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabecera (print:hidden) */}
        <div className="h-14 px-5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between shrink-0 bg-zinc-50/80 print:hidden">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-zinc-900 text-white flex items-center justify-center">
              <Calculator className="w-4 h-4" />
            </div>
            <div>
              <h3 id="cash-shift-title" className="text-sm font-bold text-zinc-900 dark:text-zinc-100 leading-none">
                Arqueo y Cierre de Caja Diario
              </h3>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                Conciliación integral de efectivo, gastos, ventas y cobranzas
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="h-8 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimir Cierre A4</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-lg text-zinc-400 dark:text-zinc-500 hover:text-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Contenido imprimible de Cierre de Caja */}
        <div
          id="printable-a4-voucher"
          className="p-5 sm:p-8 space-y-5 overflow-y-auto flex-1 font-sans text-xs text-zinc-900 dark:text-zinc-100 leading-normal"
        >
          {/* Encabezado del Cierre */}
          <div className="flex items-start justify-between pb-4 border-b-2 border-zinc-900">
            <div>
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-zinc-900 dark:text-zinc-100" />
                <h2 className="text-base font-bold text-zinc-900 dark:text-zinc-100 uppercase tracking-tight">
                  {companyName}
                </h2>
              </div>
              <p className="text-xs text-zinc-600 dark:text-zinc-400 font-medium mt-0.5">
                PLANILLA OFICIAL DE ARQUEO Y CIERRE DE CAJA
              </p>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Control Comercial Interno • Auditoría de Tesorería
              </p>
            </div>

            <div className="text-right">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200 print:justify-end">
                <Calendar className="w-3.5 h-3.5 text-zinc-600 dark:text-zinc-400 print:hidden" />
                <span className="print:hidden">Fecha: </span>
                <input
                  type="date"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="font-mono text-xs border border-zinc-300 dark:border-zinc-700 rounded px-2 py-0.5 bg-white dark:bg-zinc-900 font-bold text-zinc-900 dark:text-zinc-100 print:border-none print:p-0"
                />
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono mt-1">
                Generado: {new Date().toLocaleTimeString('es-AR')} hs
              </p>
              {activeShift && (
                <span className="text-[10px] font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 px-1.5 py-0.2 rounded border border-emerald-200 dark:border-emerald-800/70 mt-1 inline-block">
                  Turno Activo: {activeShift.shiftType.replace('TURNO_', '')} ({activeShift.cashierName})
                </span>
              )}
            </div>
          </div>

          {/* Resumen Principal de Cobros por Medios de Pago */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
              <div className="flex items-center justify-between text-zinc-600 dark:text-zinc-400 mb-1">
                <span className="text-[10px] font-bold uppercase tracking-wider">Efectivo Ventas</span>
                <Banknote className="w-3.5 h-3.5 text-emerald-800 dark:text-emerald-300" />
              </div>
              <span className="text-base font-bold font-mono text-zinc-900 dark:text-zinc-100 tabular-nums">
                ${cashSalesTotal.toLocaleString('es-AR')}
              </span>
              <p className="text-[10px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                {dailySales.filter((s) => s.paymentMethod === 'EFECTIVO').length} ventas
              </p>
            </div>

            <div className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
              <div className="flex items-center justify-between text-zinc-600 dark:text-zinc-400 mb-1">
                <span className="text-[10px] font-bold uppercase tracking-wider">Transferencias</span>
                <ArrowRightLeft className="w-3.5 h-3.5 text-sky-800 dark:text-sky-300" />
              </div>
              <span className="text-base font-bold font-mono text-zinc-900 dark:text-zinc-100 tabular-nums">
                ${transferTotal.toLocaleString('es-AR')}
              </span>
              <p className="text-[10px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                {dailySales.filter((s) => s.paymentMethod === 'TRANSFERENCIA').length} operaciones
              </p>
            </div>

            <div className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
              <div className="flex items-center justify-between text-zinc-600 dark:text-zinc-400 mb-1">
                <span className="text-[10px] font-bold uppercase tracking-wider">Tarjetas</span>
                <CreditCard className="w-3.5 h-3.5 text-sky-800 dark:text-sky-300" />
              </div>
              <span className="text-base font-bold font-mono text-zinc-900 dark:text-zinc-100 tabular-nums">
                ${(debitTotal + creditTotal).toLocaleString('es-AR')}
              </span>
              <p className="text-[10px] text-zinc-500 dark:text-zinc-400 mt-0.5">Débito y Crédito</p>
            </div>

            <div className="p-3 rounded-lg border-2 border-zinc-900 bg-zinc-900 text-white">
              <span className="text-[10px] font-bold uppercase tracking-wider block opacity-80 mb-1">
                Total Facturado
              </span>
              <span className="text-base font-bold font-mono tabular-nums">
                ${totalBilledSales.toLocaleString('es-AR')}
              </span>
              <p className="text-[10px] opacity-80 mt-0.5">{dailySales.length} ventas mostrador</p>
            </div>
          </div>

          {/* Desglose Matemático de Efectivo en Cajón */}
          <div className="p-4 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 space-y-3">
            <h4 className="text-xs font-bold text-zinc-900 dark:text-zinc-100 uppercase tracking-wider flex items-center justify-between">
              <span className="flex items-center gap-2">
                <Banknote className="w-4 h-4 text-zinc-700 dark:text-zinc-300" />
                <span>Conciliación Matemática de Efectivo Físico</span>
              </span>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono font-normal">
                Fondo + Ingresos - Gastos
              </span>
            </h4>

            {/* Fila con los 4 componentes del efectivo teórico */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                <label className="text-[10px] text-zinc-500 dark:text-zinc-400 font-bold uppercase block mb-0.5">
                  Fondo Inicial (Apertura)
                </label>
                <div className="flex items-center gap-1">
                  <span className="text-zinc-400 dark:text-zinc-500 font-bold">$</span>
                  <input
                    type="number"
                    value={initialCashInput}
                    readOnly={Boolean(activeShift)}
                    onChange={(e) => setInitialCashInput(e.target.value)}
                    className="w-full font-mono font-bold text-zinc-900 dark:text-zinc-100 bg-transparent border-0 p-0 text-sm focus:outline-none read-only:opacity-80"
                  />
                </div>
              </div>

              <div className="p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200 dark:border-emerald-800/70">
                <span className="text-[10px] text-emerald-800 dark:text-emerald-300 font-bold uppercase block mb-0.5">
                  (+) Cobros en Efectivo
                </span>
                <span className="font-mono font-bold text-sm text-emerald-800 dark:text-emerald-300">
                  ${(cashSalesTotal + cashPaymentsTotal).toLocaleString('es-AR', { minimumFractionDigits: 2 })}
                </span>
                <p className="text-[9px] text-emerald-800 dark:text-emerald-300">Ventas + Recibos Cta. Cte.</p>
              </div>

              <div className="p-2.5 rounded-lg bg-sky-50/70 border border-sky-200 dark:border-sky-800/70">
                <span className="text-[10px] text-sky-800 dark:text-sky-300 font-bold uppercase block mb-0.5">
                  (+) Aportes Manuales
                </span>
                <span className="font-mono font-bold text-sm text-sky-800 dark:text-sky-300">
                  ${manualIncomes.toLocaleString('es-AR', { minimumFractionDigits: 2 })}
                </span>
                <p className="text-[9px] text-sky-800 dark:text-sky-300">{cashMovements.filter((m) => m.movement_type === 'INGRESO').length} ingresos</p>
              </div>

              <div className="p-2.5 rounded-lg bg-rose-50/70 border border-rose-200 dark:border-rose-800/70">
                <span className="text-[10px] text-rose-800 dark:text-rose-300 font-bold uppercase block mb-0.5">
                  (-) Egresos / Devol.
                </span>
                <span className="font-mono font-bold text-sm text-rose-800 dark:text-rose-300">
                  -${(manualExpenses + cashReturnsTotal).toLocaleString('es-AR', { minimumFractionDigits: 2 })}
                </span>
                <p className="text-[9px] text-rose-800 dark:text-rose-300">
                  {cashMovements.filter((m) => m.movement_type === 'EGRESO').length} gastos · dev. ${cashReturnsTotal.toLocaleString('es-AR')}
                </p>
              </div>
            </div>

            {/* Comparación Teórico vs Real */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 items-center">
              <div className="p-3 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-800">
                <span className="text-[10px] text-zinc-500 dark:text-zinc-400 font-bold uppercase block mb-1">
                  1. Efectivo Teórico Esperado
                </span>
                <span className="font-mono font-bold text-base text-zinc-950 tabular-nums">
                  ${expectedCashInDrawer.toLocaleString('es-AR', { minimumFractionDigits: 2 })}
                </span>
              </div>

              <div className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700">
                <label htmlFor="counted-cash" className="text-[10px] text-zinc-800 dark:text-zinc-200 font-bold uppercase block mb-1">
                  2. Efectivo Real en Cajón *
                </label>
                <div className="relative">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 font-mono font-bold text-zinc-400 dark:text-zinc-500">$</span>
                  <input
                    id="counted-cash"
                    type="number"
                    min="0"
                    step="any"
                    value={countedCash}
                    onChange={(e) => setCountedCash(e.target.value)}
                    placeholder="Monto contado..."
                    className="w-full h-8 pl-6 pr-2.5 rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 font-mono font-bold text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-900"
                  />
                </div>
              </div>

              <div
                className={`p-3 rounded-lg border flex flex-col justify-between ${
                  countedCash === ''
                    ? 'bg-zinc-50 dark:bg-zinc-950 border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400'
                    : cashDifference === 0
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800/70 text-emerald-800 dark:text-emerald-300'
                    : cashDifference > 0
                    ? 'bg-sky-50 dark:bg-sky-950/60 border-sky-200 dark:border-sky-800/70 text-sky-800 dark:text-sky-300'
                    : 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800/70 text-rose-800 dark:text-rose-300'
                }`}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider block">
                  3. Diferencia de Caja
                </span>
                <span className="font-mono font-bold text-base tabular-nums">
                  {countedCash === ''
                    ? 'Ingrese monto'
                    : `${cashDifference >= 0 ? '+' : ''}$${cashDifference.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`}
                </span>
                <span className="text-[10px] font-semibold mt-0.5">
                  {countedCash === ''
                    ? 'Esperando conteo'
                    : cashDifference === 0
                    ? '✓ Caja Cuadrada Exacta'
                    : cashDifference > 0
                    ? 'Sobrante en Cajón'
                    : 'Faltante en Cajón'}
                </span>
              </div>
            </div>
          </div>

          {/* Tabla de Gastos y Movimientos de Caja Chica */}
          {cashMovements.length > 0 && (
            <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden">
              <div className="bg-zinc-100 dark:bg-zinc-800 px-3 py-1.5 border-b border-zinc-200 dark:border-zinc-800 text-xs font-bold text-zinc-800 dark:text-zinc-200 uppercase tracking-wider flex items-center justify-between">
                <span>Movimientos de Caja Chica del Día ({cashMovements.length})</span>
                <span className="font-mono font-normal text-[11px] text-zinc-500 dark:text-zinc-400">
                  Neto: ${(manualIncomes - manualExpenses).toLocaleString('es-AR', { minimumFractionDigits: 2 })}
                </span>
              </div>
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-zinc-50 dark:bg-zinc-950 border-b border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400 text-[10px] uppercase">
                  <tr>
                    <th className="py-1.5 px-3">Tipo</th>
                    <th className="py-1.5 px-3">Rubro</th>
                    <th className="py-1.5 px-3">Concepto</th>
                    <th className="py-1.5 px-3">Responsable</th>
                    <th className="py-1.5 px-3 text-right">Importe</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {cashMovements.map((m) => (
                    <tr key={m.id} className="hover:bg-zinc-50/50">
                      <td className="py-1.5 px-3">
                        <span
                          className={`inline-flex items-center gap-1 font-semibold text-[10px] px-1.5 py-0.2 rounded border ${
                            m.movement_type === 'EGRESO'
                              ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/70'
                              : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                          }`}
                        >
                          {m.movement_type === 'EGRESO' ? <ArrowDownRight className="w-2.5 h-2.5" /> : <ArrowUpRight className="w-2.5 h-2.5" />}
                          {m.movement_type}
                        </span>
                      </td>
                      <td className="py-1.5 px-3 text-zinc-700 dark:text-zinc-300 font-medium">{m.category}</td>
                      <td className="py-1.5 px-3 text-zinc-800 dark:text-zinc-200">{m.description}</td>
                      <td className="py-1.5 px-3 text-zinc-500 dark:text-zinc-400 text-[11px]">{m.responsible_name || '-'}</td>
                      <td
                        className={`py-1.5 px-3 text-right font-mono font-bold ${
                          m.movement_type === 'EGRESO' ? 'text-rose-800 dark:text-rose-300' : 'text-emerald-800 dark:text-emerald-300'
                        }`}
                      >
                        {m.movement_type === 'EGRESO' ? '-' : '+'}${m.amount.toLocaleString('es-AR', { minimumFractionDigits: 2 })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Firmas al pie A4 */}
          <div className="pt-8 grid grid-cols-2 gap-12 text-center border-t border-zinc-200 dark:border-zinc-800">
            <div className="border-t border-zinc-400 pt-1.5">
              <p className="font-bold text-zinc-900 dark:text-zinc-100 text-[11px] uppercase">{companyName}</p>
              <p className="text-[10px] text-zinc-500 dark:text-zinc-400">Firma del Cajero / Responsable de Turno</p>
            </div>
            <div className="border-t border-zinc-400 pt-1.5">
              <p className="font-bold text-zinc-900 dark:text-zinc-100 text-[11px] uppercase">Control Interno</p>
              <p className="text-[10px] text-zinc-500 dark:text-zinc-400">Supervisión / Auditoría de Tesorería</p>
            </div>
          </div>
        </div>

        {/* Footer con Botón de Cierre Formal */}
        <div className="p-3 bg-zinc-50 dark:bg-zinc-950 border-t border-zinc-200 dark:border-zinc-800 space-y-2 print:hidden">
          {closeError && (
            <div className="p-2 rounded bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-800 dark:text-rose-300">
              {closeError}
            </div>
          )}
          <div className="flex items-center justify-between">
          {shiftClosedSuccess ? (
            <span className="text-xs font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>Arqueo y Cierre asentado correctamente en base de datos</span>
            </span>
          ) : (
            <input
              type="text"
              value={closingNotes}
              onChange={(e) => setClosingNotes(e.target.value)}
              placeholder="Notas u observaciones de cierre (opcional)..."
              className="h-8 px-2.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs text-zinc-900 dark:text-zinc-100 w-80 bg-white dark:bg-zinc-900 focus:outline-none"
            />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-300 text-xs font-semibold transition-colors cursor-pointer"
            >
              Cerrar Ventana
            </button>
            <button
              type="button"
              onClick={handleConfirmCloseShift}
              disabled={countedCash === '' || closingShift || shiftClosedSuccess}
              className="h-8 px-4 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 disabled:opacity-40 text-white text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              {closingShift && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{shiftClosedSuccess ? 'Cierre Guardado' : 'Asentar Cierre de Turno'}</span>
            </button>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}
