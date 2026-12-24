import type { ApiProject } from "@/types";
import * as clients from "./clients";
import * as projects from "./projects";
import * as ledger from "./transactions";

/** Save one of the example projects the way the screens would. */
export async function saveExampleProject(workspaceId: string, example: ApiProject) {
  const client = example.client_name
    ? (await clients.list(workspaceId)).find(({ name }) => name === example.client_name) ??
      await clients.create(workspaceId, { name: example.client_name })
    : null;
  const id = await projects.create(workspaceId, { name: example.name, clientId: client?.id });
  const saved = new Map<string, string>();
  for (const cost of example.costs) {
    const price = {
      currency: cost.planned_currency,
      rate: cost.planned_rate,
      vatMode: cost.vat_mode,
      vatRateBasisPoints: cost.vat_rate_basis_points,
    };
    const product = example.products.find((item) => item.id === cost.product_id);
    if (product) {
      await projects.addProduct(workspaceId, id, {
        name: product.name,
        quantity: product.quantity,
        unitPrice: product.unit_price,
        vatMode: product.vat_mode,
        vatRateBasisPoints: product.vat_rate_basis_points,
        supplier: { unitPrice: cost.planned_amount, ...price },
      });
      const { costs } = await projects.get(workspaceId, id);
      saved.set(cost.id, costs.at(-1)!.id);
    } else {
      saved.set(cost.id, await projects.addCost(workspaceId, id, {
        group: cost.group,
        name: cost.name,
        plannedAmount: cost.planned_amount,
        plannedVatAmount: cost.planned_vat_amount,
        shareBasisPoints: cost.share_basis_points,
        ...price,
      }));
    }
    if (cost.is_final) await projects.updateCost(workspaceId, id, saved.get(cost.id)!, { isFinal: true });
  }
  for (const product of example.products) {
    if (example.costs.some((cost) => cost.product_id === product.id)) continue;
    await projects.addProduct(workspaceId, id, {
      name: product.name,
      quantity: product.quantity,
      unitPrice: product.unit_price,
      vatMode: product.vat_mode,
      vatRateBasisPoints: product.vat_rate_basis_points,
    });
  }
  for (const payment of example.payments) {
    await ledger.create(workspaceId, {
      type: payment.type,
      amount: payment.amount,
      vatAmount: payment.vat_amount,
      originalCurrency: payment.original_currency,
      originalAmount: payment.original_amount,
      feeAmount: payment.fee_amount,
      date: payment.date,
      payee: payment.payee,
      category: payment.category,
      notes: payment.notes,
      projectId: id,
      projectCostId: payment.cost_id && saved.get(payment.cost_id)!,
    });
  }
  await projects.update(workspaceId, id, { status: example.status });
  return id;
}
