import { Product } from '@/core/domain/catalog/types';

export interface ProductWithStock extends Product {
  physicalStock: number;
  reservedStock: number;
  availableStock: number;
  warehouseId: string;
  categoryName?: string;
}

export interface CreateProductWithStockDTO {
  companyId: string;
  name: string;
  description?: string;
  sku: string;
  barcode?: string;
  unitOfMeasure: 'UNIDAD' | 'KG' | 'LITRO' | 'METRO' | 'PACK';
  costPrice: number;
  salePrice: number;
  wholesalePrice?: number;
  specialPrice?: number;
  minStockAlert: number;
  storageLocation?: string;
  tracksLotsAndExpiry?: boolean;
  initialStock?: number;
  warehouseId?: string;
}

export interface UpdateProductDTO {
  name?: string;
  description?: string;
  sku?: string;
  barcode?: string;
  unitOfMeasure?: 'UNIDAD' | 'KG' | 'LITRO' | 'METRO' | 'PACK';
  costPrice?: number;
  salePrice?: number;
  wholesalePrice?: number;
  specialPrice?: number;
  minStockAlert?: number;
  storageLocation?: string;
  active?: boolean;
}

export interface IProductRepository {
  findAll(companyId: string): Promise<Product[]>;
  findAllWithStock(companyId: string): Promise<ProductWithStock[]>;
  getProductsWithStock(companyId: string): Promise<ProductWithStock[]>;
  findById(id: string): Promise<Product | null>;
  create(data: CreateProductWithStockDTO): Promise<Product>;
  update(id: string, data: UpdateProductDTO): Promise<Product>;
}
