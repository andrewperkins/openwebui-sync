import { AbstractInputSuggest, App, MarkdownView, Modal, Notice, Plugin, PluginSettingTab, Setting, TFile, TFolder, TextComponent } from "obsidian";

// ─── Settings ─────────────────────────────────────────────────────────────────

interface OpenWebUISyncSettings {
	openWebUIUrl: string;
	apiKey: string;
	knowledgeId: string;
	syncOnSave: boolean;
	lastSyncTimestamp: number;
	ignoredFolders: string[];
}

const DEFAULT_SETTINGS: OpenWebUISyncSettings = {
	openWebUIUrl: "http://localhost:3000",
	apiKey: "",
	knowledgeId: "",
	syncOnSave: false,
	lastSyncTimestamp: 0,
	ignoredFolders: [],
};

// ─── OpenWebUI API client ──────────────────────────────────────────────────────

interface OpenWebUIFile {
	id: string;
}

interface KnowledgeFile {
	id: string;
	filename?: string;
	meta?: { name?: string };
}

interface KnowledgeResponse {
	files?: KnowledgeFile[];
}

interface SyncResult {
	file: TFile;
	ok: boolean;
	error?: string;
}

class OpenWebUIClient {
	constructor(private baseUrl: string, private apiKey: string) {}

	private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
		const url = `${this.baseUrl}${path}`;
		const res = await fetch(url, {
			method,
			headers: {
				Authorization: `Bearer ${this.apiKey}`,
				...(body ? { "Content-Type": "application/json" } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
		});

		if (!res.ok) {
			const text = await res.text().catch(() => res.statusText);
			throw new Error(`${res.status} ${res.statusText}: ${text}`);
		}
		return res.json() as Promise<T>;
	}

	async uploadFile(content: string, filename: string): Promise<OpenWebUIFile> {
		// OpenWebUI expects a multipart file upload to /api/v1/files/
		const formData = new FormData();
		const blob = new Blob([content], { type: "text/markdown" });
		formData.append("file", blob, filename);

		const url = `${this.baseUrl}/api/v1/files/`;
		const res = await fetch(url, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${this.apiKey}`,
			},
			body: formData,
		});

		if (!res.ok) {
			const text = await res.text().catch(() => res.statusText);
			throw new Error(`${res.status} ${res.statusText}: ${text}`);
		}

		return res.json() as Promise<OpenWebUIFile>;
	}

	async waitForProcessing(fileId: string, maxAttempts = 30, intervalMs = 2000): Promise<void> {
		for (let i = 0; i < maxAttempts; i++) {
			const status = await this.request<{ status: string }>(
				"GET",
				`/api/v1/files/${fileId}/process/status`
			);
			if (status.status === "completed") return;
			if (status.status === "failed") throw new Error("File processing failed on OpenWebUI");
			await sleep(intervalMs);
		}
		throw new Error("File processing timed out");
	}

	async addFileToKnowledge(knowledgeId: string, fileId: string): Promise<void> {
		await this.request("POST", `/api/v1/knowledge/${knowledgeId}/file/add`, {
			file_id: fileId,
		});
	}

	async resetKnowledge(knowledgeId: string): Promise<void> {
		await this.request("POST", `/api/v1/knowledge/${knowledgeId}/reset`);
	}

	async getKnowledge(knowledgeId: string): Promise<KnowledgeResponse> {
		return this.request<KnowledgeResponse>("GET", `/api/v1/knowledge/${knowledgeId}`);
	}

	async removeFileFromKnowledge(knowledgeId: string, fileId: string): Promise<void> {
		await this.request("POST", `/api/v1/knowledge/${knowledgeId}/file/remove`, {
			file_id: fileId,
		});
	}

	async deleteFile(fileId: string): Promise<void> {
		await this.request("DELETE", `/api/v1/files/${fileId}`);
	}

	async syncFile(content: string, filename: string, knowledgeId: string): Promise<void> {
		const file = await this.uploadFile(content, filename);
		await this.waitForProcessing(file.id);
		await this.addFileToKnowledge(knowledgeId, file.id);
	}
}

// ─── Folder Suggest ────────────────────────────────────────────────────────────

class FolderSuggest extends AbstractInputSuggest<string> {
	constructor(app: App, textInputEl: HTMLInputElement, private folders: string[]) {
		super(app, textInputEl);
	}

	protected getSuggestions(query: string): string[] {
		const q = query.toLowerCase();
		return this.folders.filter((f) => f.toLowerCase().includes(q));
	}

	renderSuggestion(value: string, el: HTMLElement): void {
		el.setText(value || "(root)");
	}
}

// ─── Settings Tab ──────────────────────────────────────────────────────────────

class OpenWebUISyncSettingTab extends PluginSettingTab {
	plugin: OpenWebUISyncPlugin;

	constructor(plugin: OpenWebUISyncPlugin) {
		super(plugin.app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl("h2", { text: "OpenWebUI Sync" });

		new Setting(containerEl)
			.setName("OpenWebUI URL")
			.setDesc("Base URL of your OpenWebUI instance (e.g. http://localhost:3000)")
			.addText((text) =>
				text
					.setPlaceholder("http://localhost:3000")
					.setValue(this.plugin.settings.openWebUIUrl)
					.onChange(async (value) => {
						this.plugin.settings.openWebUIUrl = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("API Key")
			.setDesc("Bearer token for OpenWebUI API")
			.addText((text) =>
				text
					.setPlaceholder("sk-...")
					.setValue(this.plugin.settings.apiKey)
					.onChange(async (value) => {
						this.plugin.settings.apiKey = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Knowledge Base ID")
			.setDesc("ID of the OpenWebUI knowledge base to sync to")
			.addText((text) =>
				text
					.setPlaceholder("knowledge-...")
					.setValue(this.plugin.settings.knowledgeId)
					.onChange(async (value) => {
						this.plugin.settings.knowledgeId = value;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Sync on Save")
			.setDesc("Automatically sync files when they are saved")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.syncOnSave)
					.onChange(async (value) => {
						this.plugin.settings.syncOnSave = value;
						await this.plugin.saveSettings();
					})
			);

		containerEl.createEl("h3", { text: "Ignored Folders" });

		for (const folder of this.plugin.settings.ignoredFolders) {
			new Setting(containerEl)
				.setName(folder)
				.setDesc("")
				.addButton((button) =>
					button.setButtonText("Remove").onClick(async () => {
						this.plugin.settings.ignoredFolders =
							this.plugin.settings.ignoredFolders.filter((f) => f !== folder);
						await this.plugin.saveSettings();
						this.display();
					})
				);
		}

		// Build a list of all vault folder paths (including nested)
		const folderSuggestions = this.plugin.app.vault
			.getAllFolders(false)
			.map((f: TFolder) => f.path)
			.sort();

		const addSetting = new Setting(containerEl)
			.setName("Add ignored folder")
			.setDesc("Pick a vault folder — all files inside it will be ignored");

		const inputWrapper = addSetting.controlEl.createDiv({ cls: "openwebui-sync-folder-input" });
		const textComp = new TextComponent(inputWrapper);
		textComp.inputEl.placeholder = "Start typing a folder name...";
		textComp.inputEl.style.width = "100%";

		const folderSet = new Set(folderSuggestions);

		const addFolder = async (raw: string) => {
			const val = raw.trim().replace(/^\/+|\/+$/g, "");
			if (!val) return;
			if (!folderSet.has(val)) {
				new Notice(`[OpenWebUI Sync] "${val}" is not a vault folder.`);
				return;
			}
			if (this.plugin.settings.ignoredFolders.includes(val)) return;
			this.plugin.settings.ignoredFolders.push(val);
			await this.plugin.saveSettings();
			textComp.setValue("");
			this.display();
		};

		new FolderSuggest(this.plugin.app, textComp.inputEl, folderSuggestions).onSelect(
			(folder: string) => addFolder(folder)
		);

		textComp.inputEl.addEventListener("keydown", (e: KeyboardEvent) => {
			if (e.key === "Enter") {
				e.preventDefault();
				addFolder(textComp.getValue());
			}
		});

		addSetting.addButton((button) =>
			button.setButtonText("Add").onClick(() => addFolder(textComp.getValue()))
		);

		new Setting(containerEl)
			.setName("Sync Vault")
			.setDesc("Sync all vault files to the knowledge base")
			.addButton((button) =>
				button.setButtonText("Sync Now").onClick(() => this.plugin.syncAll())
			);

		new Setting(containerEl)
			.setName("Clear")
			.setDesc("Delete all files from the knowledge base")
			.addButton((button) =>
				button
					.setButtonText("Clear")
					.setWarning()
					.onClick(() => this.plugin.clear())
			);

		new Setting(containerEl)
			.setName("Last Sync")
			.setDesc(
				this.plugin.settings.lastSyncTimestamp
					? new Date(this.plugin.settings.lastSyncTimestamp).toLocaleString()
					: "Never"
			);
	}
}

// ─── Status Modal ─────────────────────────────────────────────────────────────

class SyncStatusModal extends Modal {
	private results: SyncResult[] = [];
	private errors: SyncResult[] = [];

	constructor(app: App) {
		super(app);
	}

	onOpen(): void {
		this.contentEl.createEl("h2", { text: "Syncing to OpenWebUI..." });
	}

	addResult(result: SyncResult): void {
		this.results.push(result);
		if (!result.ok) this.errors.push(result);
		this.render();
	}

	render(): void {
		this.contentEl.empty();
		this.contentEl.createEl("h2", {
			text: `Sync Complete — ${this.results.length} files, ${this.errors.length} errors`,
		});

		if (this.errors.length > 0) {
			const ul = this.contentEl.createEl("ul");
			for (const err of this.errors) {
				const li = ul.createEl("li");
				li.setText(`${err.file.path}: ${err.error}`);
			}
		}
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

// ─── Plugin ────────────────────────────────────────────────────────────────────

export default class OpenWebUISyncPlugin extends Plugin {
	settings!: OpenWebUISyncSettings;
	private syncModal: SyncStatusModal | null = null;
	private client(): OpenWebUIClient {
		return new OpenWebUIClient(this.settings.openWebUIUrl, this.settings.apiKey);
	}

	private isFileIgnored(file: TFile): boolean {
		const path = file.path.toLowerCase();
		for (const raw of this.settings.ignoredFolders) {
			const folder = raw.replace(/^\/+|\/+$/g, "").toLowerCase();
			if (!folder) continue;
			if (path.startsWith(folder + "/")) return true;
		}
		return false;
	}

	async onload(): Promise<void> {
		await this.loadSettings();
		this.addSettingTab(new OpenWebUISyncSettingTab(this));

		this.addCommand({
			id: "sync-all-vault",
			name: "Sync all vault files",
			callback: () => this.syncAll(),
		});

		this.addCommand({
			id: "sync-current-file",
			name: "Sync current file",
			callback: () => {
				const view = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (view?.file) this.syncFile(view.file);
			},
		});

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (
					this.settings.syncOnSave &&
					file instanceof TFile &&
					file.extension === "md" &&
					!this.isFileIgnored(file)
				) {
					this.syncFile(file);
				}
			})
		);

		this.registerEvent(
			this.app.vault.on("create", (file) => {
				if (
					this.settings.syncOnSave &&
					file instanceof TFile &&
					file.extension === "md" &&
					!this.isFileIgnored(file)
				) {
					this.syncFile(file);
				}
			})
		);

		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (
					this.settings.syncOnSave &&
					file instanceof TFile &&
					file.extension === "md"
				) {
					this.handleFileDeleted(pathToFilename(file.path), file.path);
				}
			})
		);
	}

	async handleFileDeleted(filename: string, displayPath: string): Promise<void> {
		if (!this.settings.apiKey || !this.settings.knowledgeId) return;

		try {
			const client = this.client();
			const kb = await client.getKnowledge(this.settings.knowledgeId);
			const matches = (kb.files || []).filter(
				(f) => (f.meta?.name ?? f.filename) === filename
			);

			if (matches.length === 0) return;

			for (const m of matches) {
				try {
					await client.removeFileFromKnowledge(this.settings.knowledgeId, m.id);
				} catch (err) {
					// Continue to attempt file deletion even if removal from KB fails
					console.warn(`[OpenWebUI Sync] removeFileFromKnowledge failed:`, err);
				}
				try {
					await client.deleteFile(m.id);
				} catch (err) {
					console.warn(`[OpenWebUI Sync] deleteFile failed:`, err);
				}
			}

			new Notice(
				`[OpenWebUI Sync] Removed ${displayPath} from knowledge base (${matches.length})`
			);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			new Notice(`[OpenWebUI Sync] Error removing ${displayPath}: ${msg}`);
		}
	}

	async syncFile(file: TFile): Promise<void> {
		if (this.isFileIgnored(file)) return;

		if (!this.settings.apiKey || !this.settings.knowledgeId) {
			new Notice("[OpenWebUI Sync] Please configure API key and Knowledge Base ID in settings.");
			return;
		}

		new Notice(`[OpenWebUI Sync] Syncing: ${file.path}`);

		try {
			const content = await this.app.vault.read(file);
			await this.client().syncFile(content, pathToFilename(file.path), this.settings.knowledgeId);
			new Notice(`[OpenWebUI Sync] Synced: ${file.path}`);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			new Notice(`[OpenWebUI Sync] Error syncing ${file.path}: ${msg}`);
		}
	}

	async syncAll(): Promise<void> {
		if (!this.settings.apiKey || !this.settings.knowledgeId) {
			new Notice("[OpenWebUI Sync] Please configure API key and Knowledge Base ID in settings.");
			return;
		}

		const files = this.app.vault.getMarkdownFiles().filter((f) => !this.isFileIgnored(f));
		this.syncModal = new SyncStatusModal(this.app);
		this.syncModal.open();

		for (const file of files) {
			try {
				const content = await this.app.vault.read(file);
				await this.client().syncFile(content, pathToFilename(file.path), this.settings.knowledgeId);
				this.syncModal.addResult({ file, ok: true });
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				this.syncModal.addResult({ file, ok: false, error: msg });
			}
		}

		this.settings.lastSyncTimestamp = Date.now();
		await this.saveSettings();
		this.syncModal.render();
	}

	async clear(): Promise<void> {
		if (!this.settings.apiKey || !this.settings.knowledgeId) {
			new Notice("[OpenWebUI Sync] Please configure API key and Knowledge Base ID in settings.");
			return;
		}

		new Notice("[OpenWebUI Sync] Clearing knowledge base...");

		try {
			await this.client().resetKnowledge(this.settings.knowledgeId);
			new Notice("[OpenWebUI Sync] Knowledge base cleared.");
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			new Notice(`[OpenWebUI Sync] Clear failed: ${msg}`);
		}
	}

	async loadSettings(): Promise<void> {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function pathToFilename(path: string): string {
	return path.replace(/\//g, "_");
}
