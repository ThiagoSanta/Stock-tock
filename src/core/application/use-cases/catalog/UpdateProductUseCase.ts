import { IProductRepository, UpdateProductDTO } from '../../ports/IProductRepository';
import { Product } from '@/core/domain/catalog/types';

export class UpdateProductUseCase {
  constructor(private productRepository: IProductRepository) {}

  async execute(id: string, dto: UpdateProductDTO): Promise<Product> {
    if (!id) {
      throw new Error('El identificador del producto es obligatorio.');
    }

    if (dto.name !== undefined && dto.name.trim().length === 0) {
      throw new Error('El nombre del producto es obligatorio.');
    }

    if (dto.sku !== undefined && dto.sku.trim().length === 0) {
      throw new Error('El código SKU es obligatorio.');
    }

    if (
      (dto.costPrice !== undefined && dto.costPrice < 0) ||
      (dto.salePrice !== undefined && dto.salePrice < 0) ||
      (dto.wholesalePrice !== undefined && dto.wholesalePrice < 0) ||
      (dto.specialPrice !== undefined && dto.specialPrice < 0)
    ) {
      throw new Error('Los precios no pueden ser negativos.');
    }

    if (dto.minStockAlert !== undefined && dto.minStockAlert < 0) {
      throw new Error('La alerta de stock mínimo no puede ser negativa.');
    }

    return await this.productRepository.update(id, {
      ...dto,
      name: dto.name?.trim(),
      sku: dto.sku?.trim().toUpperCase(),
    });
  }
}
