/**
 * Thinking picker
 *
 * Ctrl+S in the editor opens pi's own `/thinking` picker, the key Amp's CLI uses
 * for its model and effort selector. Shift+Tab still cycles levels. Enter
 * applies the level to this session; Ctrl+Shift+S inside the picker also saves it as
 * the default in settings.json, as in `/thinking`.
 *
 * pi binds Ctrl+S by default inside pickers (session sort, saving scoped models
 * or the thinking default); `keybindings.json` moves those three to Ctrl+Shift+S so
 * pi reports no shortcut conflict at startup.
 */

import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { type ExtensionAPI, SettingsManager, ThinkingSelectorComponent } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	pi.registerShortcut("ctrl+s", {
		description: "Pick the thinking level",
		handler: async (ctx) => {
			const model = ctx.model;
			if (!model) {
				ctx.ui.notify("No model selected.", "warning");
				return;
			}
			const settings = SettingsManager.create(ctx.cwd);
			await ctx.ui.custom<void>(
				(_tui, _theme, _keybindings, done) =>
					new ThinkingSelectorComponent(
						pi.getThinkingLevel(),
						getSupportedThinkingLevels(model),
						(level) => {
							pi.setThinkingLevel(level);
							done();
						},
						() => done(),
						async (level) => {
							pi.setThinkingLevel(level);
							settings.setDefaultThinkingLevel(level);
							await settings.flush();
							ctx.ui.notify(`Default thinking level: ${level}`, "info");
							done();
						},
						settings.getDefaultThinkingLevel(),
					),
			);
		},
	});
}
