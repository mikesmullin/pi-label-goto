/**
 * /label <name>       bookmark the current session-tree leaf
 * /goto <name>        jump back; later turns leave the active context
 * /goto --summarize <name>   keep a short recap of the abandoned path
 * /labels             list labels in this session
 * /unlabel <name>     remove a label
 *
 * The two core operations are also exposed to the model as tool calls:
 *   label(label)                       bookmark the current position
 *   goto(label, summarize?, note?)     jump back, pruning later turns from
 *                                      context, then inject `note` as a
 *                                      user message so the agent continues
 *                                      automatically from the checkpoint
 *
 * Pi sessions are append-only trees. /goto moves the leaf pointer, so the
 * turns between here and the label drop out of the model's context. They
 * stay in the session JSONL and remain reachable via /tree.
 * File edits, git state, and running processes are NOT reverted.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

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
				if (pendingGoto?.name === name) pendingGoto = null;
				return;
			}
			if (ctx.sessionManager.getLeafId() === targetId) {
				ctx.ui.notify(`Already at "${name}"`, "info");
				if (pendingGoto?.name === name) pendingGoto = null;
				return;
			}

			await ctx.waitForIdle();
			try {
				const result = await ctx.navigateTree(targetId, {
					summarize,
					customInstructions: summarize
						? "Summarize the abandoned detour: decisions, file changes, and anything still useful."
						: undefined,
				});
				if (result?.cancelled) {
					ctx.ui.notify("Goto cancelled", "warning");
					if (pendingGoto?.name === name) pendingGoto = null;
					return;
				}
			} catch (err) {
				ctx.ui.notify(
					`Goto to "${name}" failed: ${err instanceof Error ? err.message : String(err)}`,
					"error",
				);
				if (pendingGoto?.name === name) pendingGoto = null;
				return;
			}
			refresh(ctx);
			ctx.ui.notify(
				summarize
					? `Jumped to "${name}" (abandoned path summarized)`
					: `Jumped to "${name}" (later context dropped from the active branch)`,
				"info",
			);

			// If this /goto was dispatched by the goto tool, hand control back to
			// the model: inject the note as a user message so it continues from the
			// checkpoint instead of sitting idle. Manual /goto by the user stays
			// silent (no pending request to consume).
			const pending = pendingGoto;
			if (pending?.dispatched && pending.name === name) {
				pendingGoto = null;
				const note =
					pending.note?.trim() ||
					`Continue from the "${name}" checkpoint. The conversation was just rewound here by the goto tool; turns after the checkpoint are no longer in your context.`;
				await pi.sendUserMessage(note);
			}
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

	// ------------------------------------------------------------------
	// Model-facing tools: label(name) and goto(name).
	//
	// Tools receive ExtensionToolContext, NOT ExtensionCommandContext, so
	// they cannot call ctx.waitForIdle()/ctx.navigateTree() directly (those
	// can deadlock mid-turn). For `goto` the tool records the request and
	// terminates the turn; the agent_settled handler below then dispatches
	// the /goto command while the agent is idle. Same pattern as the
	// official reload-runtime.ts example.
	// ------------------------------------------------------------------

	let pendingGoto: {
		name: string;
		summarize: boolean;
		note?: string;
		dispatched?: boolean;
	} | null = null;

	const ok = (text: string) => ({
		content: [{ type: "text" as const, text }],
		details: {},
	});

	pi.registerTool({
		name: "label",
		label: "Label",
		description:
			"Bookmark the current chat position under a name, so you can return to it later " +
			"with the goto tool. Reusing a name moves the bookmark to here. " +
			"Use it to checkpoint known-good states (e.g. before a risky refactor).",
		promptSnippet: "Bookmark the current chat position for a later goto",
		promptGuidelines: [
			"Use the label tool when asked to checkpoint the conversation so it can be rewound later with the goto tool.",
		],
		parameters: Type.Object({
			label: Type.String({ description: "Name for this bookmark." }),
		}),

		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			if (signal?.aborted) return ok("Cancelled.");
			const name = (params.label ?? "").trim();
			if (!name) throw new Error('Missing required parameter "label".');
			const leafId = ctx.sessionManager.getLeafId();
			if (!leafId) throw new Error("Nothing to label yet — send a message first.");
			const existingId = collectLabels(ctx.sessionManager).get(name);
			if (existingId && existingId !== leafId) pi.setLabel(existingId, undefined);
			pi.setLabel(leafId, name);
			refresh(ctx);
			return ok(`Labeled current position as "${name}".`);
		},
	});

	pi.registerTool({
		name: "goto",
		label: "Goto",
		description:
			"Rewind the conversation to a bookmark created with the label tool. All turns after " +
			"that position drop out of the model's context (they stay in the session file, " +
			"reachable via /tree). Set summarize=true to keep a short AI recap of the abandoned " +
			"turns. After the jump, your note is delivered as a user message so you continue " +
			"working from the checkpoint. Rewinds the conversation only — file edits, git state, " +
			"and running processes are NOT reverted. This ends the current turn; do no further " +
			"work after calling it.",
		promptSnippet: "Jump back to a label, prune later turns from context, and continue via an injected note",
		promptGuidelines: [
			"Use the goto tool to return to a checkpoint; after it returns, do no further work because the turns you take would be pruned from context — the tool injects your note as a user message to continue you.",
			"Always pass a note to goto telling your future self what to do next (e.g. the next loop iteration's task); it arrives as a user message right after the jump.",
			"Use goto with summarize=true when the abandoned detour may contain decisions worth remembering.",
		],
		parameters: Type.Object({
			label: Type.String({ description: "Name of the bookmark to jump back to." }),
			summarize: Type.Optional(
				Type.Boolean({
					description: "Keep a short AI summary of the abandoned turns in context.",
				}),
			),
			note: Type.Optional(
				Type.String({
					description:
						"Instructions delivered as a user message after the jump so the agent continues " +
						"from the checkpoint (e.g. the next task in a loop). Defaults to a generic continue prompt.",
				}),
			),
		}),

		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			if (signal?.aborted) return ok("Cancelled.");
			refresh(ctx);
			const name = (params.label ?? "").trim();
			if (!name) throw new Error('Missing required parameter "label".');
			const targetId = labels.get(name);
			if (!targetId) {
				const known = [...labels.keys()].join(", ") || "(none)";
				throw new Error(`No label named "${name}". Known labels: ${known}`);
			}
			if (ctx.sessionManager.getLeafId() === targetId) {
				return ok(`Already at "${name}" — nothing to do.`);
			}
			const summarize = params.summarize ?? false;
			const note = params.note?.trim();
			pendingGoto = { name, summarize, note };
			return {
				content: [
					{
						type: "text" as const,
						text:
							`Jump to "${name}" queued — the conversation rewinds when this turn ends` +
							(summarize ? " (abandoned turns will be summarized first)" : "") +
							`. Then ${note ? `your note will arrive as a user message: "${note}"` : "a continue prompt will arrive as a user message"}.` +
							" Do not do any more work: further turns will be pruned from context.",
					},
				],
				details: {},
				terminate: true,
			};
		},
	});

	pi.on("agent_settled", async (_event, ctx) => {
		const pending = pendingGoto;
		if (!pending || pending.dispatched) return;
		pending.dispatched = true;
		// The label may have been removed while the turn was finishing.
		refresh(ctx);
		if (!labels.has(pending.name)) {
			pendingGoto = null;
			ctx.ui.notify(`Goto to "${pending.name}" skipped — label no longer exists`, "warning");
			return;
		}
		// Run the real /goto command while the agent is idle; expandPromptTemplates
		// dispatches it as a command, not as model input. The command handler
		// consumes pendingGoto and injects the continue note after navigating.
		const args = `${pending.name}${pending.summarize ? " --summarize" : ""}`;
		await pi.sendUserMessage(`/goto ${args}`, { expandPromptTemplates: true });
	});
}
