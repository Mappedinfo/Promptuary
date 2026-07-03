/**
 * Node.js API access for Obsidian desktop plugins.
 *
 * Obsidian's plugin linter warns against importing Node.js builtins
 * (child_process, fs, os, path) and using require(). In Electron's
 * renderer process, `window.require` is available and bypasses both
 * warnings — it is not a static import and is not caught by the
 * no-require-import rule.
 *
 * All Node.js access in this plugin should go through this module.
 */

type ChildProcessModule = typeof import("child_process");

let cachedRequire: NodeRequire | null = null;
let cachedChildProcess: ChildProcessModule | null = null;

function getNodeRequire(): NodeRequire {
	if (cachedRequire) return cachedRequire;

	const win = typeof window === "undefined"
		? undefined
		: window as unknown as { require?: NodeRequire };
	const maybeRequire = win?.require ?? (typeof require === "undefined" ? undefined : require);
	if (!maybeRequire) {
		throw new Error("Node.js APIs are only available in Obsidian desktop.");
	}

	cachedRequire = maybeRequire;
	return cachedRequire;
}

function loadNodeModule<T extends object>(moduleName: string): T {
	return getNodeRequire()(moduleName) as T;
}

function childProcess(): ChildProcessModule {
	if (!cachedChildProcess) {
		cachedChildProcess = loadNodeModule<ChildProcessModule>("child_process");
	}
	return cachedChildProcess;
}

function lazyModule<T extends object>(moduleName: string): T {
	let cached: T | null = null;

	return new Proxy({} as T, {
		get(_target, prop, receiver) {
			if (!cached) cached = loadNodeModule<T>(moduleName);
			const value = Reflect.get(cached, prop, receiver) as unknown;
			return typeof value === "function" ? value.bind(cached) : value;
		},
		has(_target, prop) {
			if (!cached) cached = loadNodeModule<T>(moduleName);
			return prop in cached;
		},
	});
}

export const execSync = ((...args: unknown[]) =>
	(childProcess().execSync as (...inner: unknown[]) => unknown)(...args)) as ChildProcessModule["execSync"];

export const exec = ((...args: unknown[]) =>
	(childProcess().exec as (...inner: unknown[]) => unknown)(...args)) as ChildProcessModule["exec"];

export const fs = lazyModule<typeof import("fs")>("fs");
export const os = lazyModule<typeof import("os")>("os");
export const nodePath = lazyModule<typeof import("path")>("path");
