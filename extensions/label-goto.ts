/**
 * /label <name>       bookmark the current session-tree leaf
 * /goto <name>        jump back; later turns leave the active context
 * /goto --summarize <name>   keep a short recap of the abandoned path
 * /labels             list labels in this session
 * /unlabel <name>     remove a label
 *
 * Pi sessions are append-only trees. /goto moves the leaf pointer, so the
 * turns between here and the label drop out of the model's context. They
 * stay in the session JSONL and remain reachable via /tree.
 * File edits, git state, and running processes are NOT reverted.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type SM = {
	getEntries: () => Array<{ id: string }>;
	getLabel: (id: string) => string | undefined;
	getLeafId: () => string | null;
};

function collectLabels(sm: SM): Map<string, string> {
	const labels = new Map<string, string>();
	for (const entry of sm.getEntries()) {
		const name = sm.getLabel(entry.id);
		if (name) labels.set(name, entry.id); // last writer wins
	}
	return labels;
}

export default function (pi: ExtensionAPI) {
	let labels = new Map<string, string>();

	const refresh = (ctx: { sessionManager: SM }) => {
		labels = collectLabels(ctx.sessionManager);
	};

	pi.on("session_start", async (_event, ctx) => refresh(ctx));

	const complete = (prefix: string) => {
		const items = [...labels.keys()]
			.filter((n) => n.startsWith(prefix))
			.map((n) => ({ value: n, label: n }));
		return items.length ? items : null;
	};

	pi.registerCommand("label", {
		description: "Bookmark the current chat position (/label <name>)",
		handler: async (args, ctx) => {
			const name = (args ?? "").trim();
			if (!name) {
				ctx.ui.notify("Usage: /label <name>", "warning");
				return;
			}
			const leafId = ctx.sessionManager.getLeafId();
			if (!leafId) {
				ctx.ui.notify("Nothing to label yet — send a message first.", "warning");
				return;
			}
			const existingId = collectLabels(ctx.sessionManager).get(name);
			if (existingId && existingId !== leafId) {
				pi.setLabel(existingId, undefined);
			}
			pi.setLabel(leafId, name);
			refresh(ctx);
			ctx.ui.notify(`Labeled current position as "${name}"`, "info");
		},
	});

	pi.registerCommand("goto", {
		description: "Jump back to a labeled position (/goto <name> [--summarize])",
		getArgumentCompletions: complete,
		handler: async (args, ctx) => {
			refresh(ctx);
			const raw = (args ?? "").trim();
			const summarize = /(?:^|\s)--summarize(?:\s|$)/.test(raw);
			let name = raw.replace(/(?:^|\s)--summarize(?:\s|$)/g, " ").trim();

			if (!name) {
				if (labels.size === 0) {
					ctx.ui.notify("No labels yet. Use /label <name> first.", "warning");
					return;
				}
				const picked = await ctx.ui.select("Jump to label", [...labels.keys()]);
				if (!picked) return;
				name = picked;
			}

			const targetId = labels.get(name);
			if (!targetId) {
				ctx.ui.notify(`No label named "${name}". Use /labels.`, "warning");
				return;
			}
			if (ctx.sessionManager.getLeafId() === targetId) {
				ctx.ui.notify(`Already at "${name}"`, "info");
				return;
			}

			await ctx.waitForIdle();
			const result = await ctx.navigateTree(targetId, {
				summarize,
				customInstructions: summarize
					? "Summarize the abandoned detour: decisions, file changes, and anything still useful."
					: undefined,
			});
			if (result?.cancelled) {
				ctx.ui.notify("Goto cancelled", "warning");
				return;
			}
			refresh(ctx);
			ctx.ui.notify(
				summarize
					? `Jumped to "${name}" (abandoned path summarized)`
					: `Jumped to "${name}" (later context dropped from the active branch)`,
				"info",
			);
		},
	});

	pi.registerCommand("labels", {
		description: "List labeled chat positions",
		handler: async (_args, ctx) => {
			refresh(ctx);
			if (labels.size === 0) {
				ctx.ui.notify("No labels in this session.", "info");
				return;
			}
			const leafId = ctx.sessionManager.getLeafId();
			const lines = [...labels.entries()].map(
				([name, id]) => `${name}${id === leafId ? "  (current)" : ""}`,
			);
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});

	pi.registerCommand("unlabel", {
		description: "Remove a label (/unlabel <name>)",
		getArgumentCompletions: complete,
		handler: async (args, ctx) => {
			refresh(ctx);
			const name = (args ?? "").trim();
			if (!name) {
				ctx.ui.notify("Usage: /unlabel <name>", "warning");
				return;
			}
			const entryId = labels.get(name);
			if (!entryId) {
				ctx.ui.notify(`No label named "${name}"`, "warning");
				return;
			}
			pi.setLabel(entryId, undefined);
			refresh(ctx);
			ctx.ui.notify(`Removed label "${name}"`, "info");
		},
	});
}
