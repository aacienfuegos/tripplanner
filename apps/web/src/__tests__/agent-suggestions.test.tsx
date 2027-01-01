import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { AgentSuggestions, SuggestionRow, SuggestionsNotice } from "@/components/agents/agent-suggestions";
import { acceptAgentSuggestion, dismissAgentSuggestion } from "@/actions/suggestions";

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: ReactNode; className?: string }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock("@/actions/suggestions", () => ({
  acceptAgentSuggestion: vi.fn(async () => ({ ok: true })),
  dismissAgentSuggestion: vi.fn(async () => ({ ok: true })),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const HTML = '<img src=x onerror="alert(1)">';

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the Agent suggestions block (CA19, CA22, CA27)", () => {
  it("shows nothing without pending suggestions", () => {
    const { container } = render(<AgentSuggestions tripId="trip-a" items={[]} more={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows each suggestion as text, with who suggested it, and accepts or dismisses that one", async () => {
    const { container } = render(
      <AgentSuggestions
        tripId="trip-a"
        items={[
          { id: "s1", title: "Ryokan Kurashiki", details: ["Kurashiki", "Apr 5, 2026 – Apr 6, 2026"], notes: HTML, by: "Investigador" },
          { id: "s2", title: null, details: [], notes: null, by: null },
        ]}
        more={false}
      />,
    );

    expect(screen.getByRole("heading", { name: "Agent suggestions" })).toBeInTheDocument();
    expect(screen.getByText("Ryokan Kurashiki")).toBeInTheDocument();
    expect(screen.getByText("Suggested by Investigador")).toBeInTheDocument();
    expect(screen.getByText("Kurashiki · Apr 5, 2026 – Apr 6, 2026")).toBeInTheDocument();
    expect(screen.getByText(HTML)).toBeInTheDocument();
    expect(screen.getByText("Suggestion without valid data")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText(/more pending suggestions/)).toBeNull();

    fireEvent.click(screen.getAllByRole("button", { name: "Accept" })[0]);
    await waitFor(() => expect(acceptAgentSuggestion).toHaveBeenCalledWith("trip-a", "s1"));
    fireEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[1]);
    await waitFor(() => expect(dismissAgentSuggestion).toHaveBeenCalledWith("trip-a", "s2"));
  });

  it("says when there are more pending than it shows", () => {
    render(<AgentSuggestions tripId="trip-a" items={[{ id: "s1", title: "Ryokan", details: [], notes: null, by: null }]} more />);
    expect(screen.getByText("There are more pending suggestions: they show here as you accept or dismiss these.")).toBeInTheDocument();
  });
});

describe("the notice on the trip's page", () => {
  it("shows nothing without pending suggestions", () => {
    const { container } = render(<SuggestionsNotice tripId="trip-a" accommodations={0} activities={0} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("says how many there are and links each kind to its section", () => {
    render(<SuggestionsNotice tripId="trip-a" accommodations={1} activities={25} />);
    expect(screen.getByText("26 pending agent suggestions")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "1 accommodation" })).toHaveAttribute("href", "/trips/trip-a/accommodations");
    expect(screen.getByRole("link", { name: "25 activities" })).toHaveAttribute("href", "/trips/trip-a/activities");
  });

  it("leaves out the kind that has none", () => {
    render(<SuggestionsNotice tripId="trip-a" accommodations={0} activities={1} />);
    expect(screen.getByText("1 pending agent suggestion")).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
});

describe("a suggestion on the timeline", () => {
  const notes = `${HTML}\n${"Long notes. ".repeat(60)}the end`;
  const row = {
    kind: "ACCOMMODATION",
    item: { id: "s1", title: `Ryokan ${HTML}`, details: ["Kurashiki"], notes, by: "Investigador" },
    lead: "Check-in",
    detail: "5 Apr – 8 Apr, 3 nights",
  } as const;

  function openCard() {
    render(<SuggestionRow tripId="trip-a" row={row} />);
    fireEvent.click(screen.getByRole("button", { name: /Ryokan/ }));
    return screen.findByRole("dialog");
  }

  it("is a button with its dates and a visible tag, and what the agent wrote is text", () => {
    const { container } = render(<SuggestionRow tripId="trip-a" row={row} />);
    const button = screen.getByRole("button");
    expect(button).toHaveTextContent("Check-in");
    expect(button).toHaveTextContent(`Ryokan ${HTML} · 5 Apr – 8 Apr, 3 nights`);
    expect(screen.getByText("Suggestion")).not.toHaveClass("sr-only");
    expect(container.querySelector("img")).toBeNull();
  });

  it("opens its card with the whole notes, as text, and accepting closes it", async () => {
    const dialog = await openCard();
    expect(dialog).toHaveAccessibleName(`Ryokan ${HTML}`);
    expect(within(dialog).getByText("Suggested by Investigador")).toBeInTheDocument();
    const shown = within(dialog).getByText(/Long notes/);
    expect(shown.textContent).toBe(notes);
    expect(shown.className).not.toContain("line-clamp");
    expect(document.querySelector("img")).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(acceptAgentSuggestion).toHaveBeenCalledWith("trip-a", "s1");
    expect(toast.success).toHaveBeenCalledWith("Suggestion accepted");
  });

  it("dismissing closes it too", async () => {
    const dialog = await openCard();
    fireEvent.click(within(dialog).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(dismissAgentSuggestion).toHaveBeenCalledWith("trip-a", "s1");
  });

  it("stays open with the error if the action fails", async () => {
    vi.mocked(acceptAgentSuggestion).mockResolvedValueOnce({ ok: false, error: "invalid" });
    vi.mocked(dismissAgentSuggestion).mockRejectedValueOnce(new Error("network"));
    const dialog = await openCard();
    fireEvent.click(within(dialog).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Dismiss" })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });
});
