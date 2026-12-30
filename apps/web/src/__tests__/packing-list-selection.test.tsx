import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { en } from "@/i18n";
import { PackingList } from "@/components/packing/packing-list";
import { deletePackingItems, movePackingItems, setPackedPackingItems } from "@/actions/packing";
import type { PackingItem, Suitcase } from "@/types";

vi.mock("@/actions/packing", () => ({
  createPackingItem: vi.fn(),
  updatePackingItem: vi.fn(),
  togglePackingItem: vi.fn(),
  deletePackingItem: vi.fn(),
  addDefaultPackingItems: vi.fn(),
  addDiveEquipmentToPackingList: vi.fn(),
  movePackingItems: vi.fn(),
  deletePackingItems: vi.fn(),
  setPackedPackingItems: vi.fn(),
  unpackAllPackingItems: vi.fn(),
  copyPackingFromTrip: vi.fn(),
}));
vi.mock("@/actions/suitcases", () => ({
  createSuitcase: vi.fn(),
  updateSuitcase: vi.fn(),
  deleteSuitcase: vi.fn(),
}));

const TRIP = "trip-1";
const CABIN: Suitcase = {
  id: "bag-1", tripId: TRIP, name: "Cabina", type: "CABIN", weightGrams: null, createdAt: new Date(0),
};

function item(id: string, name: string, packed = false): PackingItem {
  return { id, tripId: TRIP, suitcaseId: null, category: "Varios", name, packed, quantity: 1, agentGrantId: null };
}

const ITEMS = [item("jersey", "Jersey"), item("gafas", "Gafas", true), item("cepillo", "Cepillo")];

const button = (name: string) => screen.getByRole("button", { name });
const checkbox = (name: string) => screen.getByRole("checkbox", { name });
const search = () => screen.getByRole("searchbox");
const expectCount = (n: number) => expect(screen.getByText(en.packingSelectedCount(n))).toBeInTheDocument();

async function startSelecting(...names: string[]) {
  const user = userEvent.setup();
  render(
    <PackingList
      tripId={TRIP}
      items={ITEMS}
      suitcases={[CABIN]}
      unitSystem="METRIC"
      tripsToCopy={[]}
      initialView="category"
    />,
  );
  await user.click(button(en.packingSelect));
  for (const name of names) await user.click(checkbox(name));
  return user;
}

// Jersey and Gafas selected and then hidden by a search that leaves only Cepillo, also selected.
async function selectAllThreeAndSearch() {
  const user = await startSelecting("Jersey", "Gafas");
  await user.type(search(), "cepillo");
  await user.click(checkbox("Cepillo"));
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the packing selection acts on what is visible (CA30)", () => {
  it("counts only the visible selected items, and the hidden ones count again without the search", async () => {
    const user = await selectAllThreeAndSearch();
    expectCount(1);

    await user.clear(search());
    expectCount(3);
    for (const { name } of ITEMS) expect(checkbox(name)).toBeChecked();
  });

  it("moves only the visible selected items", async () => {
    const user = await selectAllThreeAndSearch();
    await user.click(button(en.packingMoveToSuitcase));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: CABIN.name }));
    await waitFor(() => expect(movePackingItems).toHaveBeenCalledExactlyOnceWith(TRIP, ["cepillo"], CABIN.id));
  });

  it.each([
    [en.packingMarkPacked, true],
    [en.packingUnmark, false],
  ])("%s changes only the visible selected items", async (label, packed) => {
    const user = await selectAllThreeAndSearch();
    await user.click(button(label));
    await waitFor(() => expect(setPackedPackingItems).toHaveBeenCalledExactlyOnceWith(TRIP, ["cepillo"], packed));
  });

  it("asks about and deletes only the visible selected items", async () => {
    const user = await selectAllThreeAndSearch();
    await user.click(button(en.delete));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(en.confirmDeletePackingItems(1))).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: en.delete }));
    await waitFor(() => expect(deletePackingItems).toHaveBeenCalledExactlyOnceWith(TRIP, ["cepillo"]));
  });

  it("does the same with the pending filter", async () => {
    const user = await startSelecting("Jersey", "Gafas");
    await user.click(button(en.packingOnlyPending));
    expectCount(1);
    await user.click(button(en.packingMarkPacked));
    await waitFor(() => expect(setPackedPackingItems).toHaveBeenCalledExactlyOnceWith(TRIP, ["jersey"], true));
  });

  it("disables every action with no selected item in view", async () => {
    const user = await startSelecting("Jersey", "Gafas");
    await user.type(search(), "cepillo");
    expectCount(0);
    for (const label of [en.packingMoveToSuitcase, en.packingMarkPacked, en.packingUnmark, en.delete]) {
      expect(button(label)).toBeDisabled();
    }
  });

  it("acts on the whole selection with no search or filter", async () => {
    const user = await startSelecting();
    await user.click(button(en.selectAll));
    expectCount(3);
    await user.click(button(en.packingMarkPacked));
    await waitFor(() =>
      expect(setPackedPackingItems).toHaveBeenCalledExactlyOnceWith(TRIP, ["jersey", "gafas", "cepillo"], true));
  });
});
