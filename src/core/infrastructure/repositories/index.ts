/**
 * repositories/index.ts
 * Barrel de repositorios SQLite. Sustituye a las implementaciones de Supabase.
 * Importar siempre desde aquí para facilitar futuros cambios.
 */
export { SqliteProductRepository }   from './SqliteProductRepository';
export { SqliteContactRepository }   from './SqliteContactRepository';
export { SqliteInventoryRepository } from './SqliteInventoryRepository';
export { SqliteOrderRepository }     from './SqliteOrderRepository';
export { SqlitePurchaseRepository }  from './SqlitePurchaseRepository';
export { SqliteSaleRepository }      from './SqliteSaleRepository';
export { SqliteSettingsRepository }  from './SqliteSettingsRepository';
export { SqliteAlertRepository }     from './SqliteAlertRepository';
