
import { 
  Beam, 
  LoadItem, 
  Config, 
  CalculationResult, 
  ProcessedSlot, 
  Layer 
} from '../types.ts';
import { BEAM_CATALOG } from '../constants.ts';

export class LoadingEngine {
  private static MAX_SHIM_HEIGHT = 15; 

  static calculate(items: LoadItem[], config: Config): CalculationResult {
    if (items.length === 0) {
      return { layers: [], totalWeight: 0, totalHeight: 0, maxWidthUsed: 0, errors: [], warnings: [], engineeringNotes: [] };
    }

    const engineeringNotes: string[] = ["Protocolo de Segurança Ativa Gerdau v10.0"];
    const warnings: string[] = [];
    const errors: string[] = [];
    const mandatorySpacing = config.fixedGap || 0;

    // 1. Converter itens para slots físicos
    let pool = this.flattenItemsToSlots(items);
    
    // 2. Ordenar por prioridade (P10 base -> P1 topo)
    pool.sort((a, b) => b.priority - a.priority);

    // 3. Construção Inicial das Camadas
    let layers = this.buildInitialLayers(pool, config, mandatorySpacing);

    // 4. --- SISTEMA DE ESTABILIZAÇÃO DE PIRÂMIDE (LOOP DE SEGURANÇA) ---
    // Reprocessamos até que a condição Largura(Base) >= Largura(Topo) seja verdadeira para todos os níveis
    let stable = false;
    let attempts = 0;
    while (!stable && attempts < 10) {
      stable = true;
      for (let i = 0; i < layers.length - 1; i++) {
        const base = layers[i];
        const top = layers[i + 1];

        if (top.totalWidth > base.totalWidth) {
          stable = false;
          // Tentativa A: Expandir a base via espaçamento
          const itemsWidthBase = base.slots.reduce((s, slot) => s + slot.width, 0);
          if (base.slots.length > 1) {
            const neededSpacing = (top.totalWidth - itemsWidthBase) / (base.slots.length - 1);
            const potentialBaseWidth = itemsWidthBase + (base.slots.length - 1) * neededSpacing;
            
            if (potentialBaseWidth <= config.maxWidth) {
              base.effectiveSpacing = neededSpacing;
              base.totalWidth = potentialBaseWidth;
              engineeringNotes.push(`Nível ${i+1}: Espaçamento expandido para ${neededSpacing.toFixed(1)}cm para suportar topo.`);
              continue;
            }
          }

          // Tentativa B: Redistribuição (Descer feixes do topo para a base)
          // Se o topo é mais largo e a base tem espaço físico no caminhão, descemos um feixe
          const lastSlotTop = top.slots[top.slots.length - 1];
          const canFitInBase = (base.totalWidth + base.effectiveSpacing + lastSlotTop.width) <= config.maxWidth;
          
          if (canFitInBase) {
            top.slots.pop();
            base.slots.push(lastSlotTop);
            // Re-calcular larguras
            this.updateLayerDimensions(base, base.effectiveSpacing);
            if (top.slots.length === 0) {
              layers.splice(i + 1, 1);
            } else {
              this.updateLayerDimensions(top, top.effectiveSpacing);
            }
            engineeringNotes.push(`Nível ${i+1}: Redistribuição realizada. Item movido do topo para a base para estabilizar geometria.`);
          } else {
            // Se não dá para expandir nem redistribuir, temos um erro crítico
            errors.push(`ERRO DE ESTABILIDADE: O Nível ${i+2} (${top.totalWidth.toFixed(0)}cm) é mais largo que sua base de apoio (${base.totalWidth.toFixed(0)}cm). Remova itens do topo.`);
            stable = true; // Força saída para reportar erro
          }
        }
      }
      attempts++;
    }

    // Validação Final de Pirâmide
    for (let i = 0; i < layers.length - 1; i++) {
      if (layers[i+1].totalWidth > layers[i].totalWidth + 0.1) {
        errors.push(`BLOQUEIO DE SEGURANÇA: Geometria de pirâmide violada no nível ${i+1}.`);
      }
    }

    let totalWeight = 0;
    let totalHeight = 0;
    let maxWidthUsed = 0;

    layers.forEach((layer) => {
      totalWeight += layer.slots.reduce((s, slot) => s + slot.weight, 0);
      totalHeight += layer.maxHeight + config.woodHeight;
      if (layer.totalWidth > maxWidthUsed) maxWidthUsed = layer.totalWidth;
    });

    if (config.enableHeightLimit && totalHeight > config.maxHeightLimit) {
      errors.push(`LIMITE DE ALTURA: Carga com ${totalHeight.toFixed(1)}cm excede o limite de ${config.maxHeightLimit}cm.`);
    }

    return {
      layers,
      totalWeight,
      totalHeight,
      maxWidthUsed,
      errors,
      warnings,
      engineeringNotes
    };
  }

  private static updateLayerDimensions(layer: Layer, spacing: number) {
    const itemsWidth = layer.slots.reduce((acc, s) => acc + s.width, 0);
    const gapsWidth = Math.max(0, layer.slots.length - 1) * spacing;
    layer.totalWidth = itemsWidth + gapsWidth;
    layer.effectiveSpacing = spacing;
    const heights = layer.slots.map(s => s.height);
    layer.maxHeight = Math.max(...heights);
    layer.minHeight = Math.min(...heights);
  }

  private static buildInitialLayers(pool: ProcessedSlot[], config: Config, spacing: number): Layer[] {
    let layers: Layer[] = [];
    let remainingPool = [...pool];

    while (remainingPool.length > 0) {
      let currentLayerSlots: ProcessedSlot[] = [];
      let currentWidth = 0;
      let i = 0;

      while (i < remainingPool.length) {
        const slot = remainingPool[i];
        const requiredWidth = currentLayerSlots.length === 0 ? slot.width : spacing + slot.width;
        
        const fitsWidth = (currentWidth + requiredWidth) <= config.maxWidth;
        
        let fitsHeight = true;
        if (currentLayerSlots.length > 0) {
          const maxHeight = Math.max(...currentLayerSlots.map(s => s.height), slot.height);
          const minHeight = Math.min(...currentLayerSlots.map(s => s.height), slot.height);
          if (maxHeight - minHeight > this.MAX_SHIM_HEIGHT) fitsHeight = false;
        }

        if (fitsWidth && fitsHeight) {
          currentLayerSlots.push(slot);
          currentWidth += requiredWidth;
          remainingPool.splice(i, 1);
        } else {
          i++;
        }
      }

      if (currentLayerSlots.length > 0) {
        layers.push(this.createLayer(layers.length, currentLayerSlots, spacing));
      } else {
        const item = remainingPool.shift()!;
        layers.push(this.createLayer(layers.length, [item], spacing));
      }
    }
    return layers;
  }

  private static flattenItemsToSlots(items: LoadItem[]): ProcessedSlot[] {
    const slots: ProcessedSlot[] = [];
    // 12m
    items.filter(i => i.length === 12).forEach(item => {
      const beam = BEAM_CATALOG.find(b => b.id === item.beamId)!;
      for (let i = 0; i < item.quantity; i++) {
        slots.push({
          width: beam.width, height: beam.height, weight: beam.weight12m, priority: item.priority,
          isPaired: false, beams: [{ bitola: beam.bitola, length: 12, weight: beam.weight12m }]
        });
      }
    });
    // 6m Pairing
    const items6m = items.filter(i => i.length === 6);
    const grouped6m: Record<string, LoadItem[]> = {};
    items6m.forEach(item => {
      const key = `${item.priority}_${item.beamId}`;
      if (!grouped6m[key]) grouped6m[key] = [];
      grouped6m[key].push(item);
    });
    for (const key in grouped6m) {
      const group = grouped6m[key];
      const beam = BEAM_CATALOG.find(b => b.id === group[0].beamId)!;
      let totalQty = group.reduce((sum, item) => sum + item.quantity, 0);
      while (totalQty >= 2) {
        slots.push({
          width: beam.width, height: beam.height, weight: beam.weight12m, priority: group[0].priority,
          isPaired: true, beams: [
            { bitola: beam.bitola, length: 6, weight: beam.weight12m / 2 },
            { bitola: beam.bitola, length: 6, weight: beam.weight12m / 2 }
          ]
        });
        totalQty -= 2;
      }
      if (totalQty === 1) {
        slots.push({
          width: beam.width, height: beam.height, weight: beam.weight12m / 2, priority: group[0].priority,
          isPaired: false, beams: [{ bitola: beam.bitola, length: 6, weight: beam.weight12m / 2 }]
        });
      }
    }
    return slots;
  }

  private static createLayer(index: number, slots: ProcessedSlot[], spacing: number): Layer {
    const itemsWidth = slots.reduce((acc, s) => acc + s.width, 0);
    const gapsWidth = Math.max(0, slots.length - 1) * spacing;
    const totalWidth = itemsWidth + gapsWidth;
    
    const heights = slots.map(s => s.height);
    const maxHeight = Math.max(...heights);
    const minHeight = Math.min(...heights);
    return { index, slots, totalWidth, effectiveSpacing: spacing, maxHeight, minHeight, heightDiff: maxHeight - minHeight,
      priority: slots.length > 0 ? Math.min(...slots.map(s => s.priority)) : 1
    };
  }
}
