import {exportFileName, sessionMarkdown} from './markdown.js';
import {
    clearSession,
    renderList,
    renderSession,
    sortSessions,
    type ViewState,
} from './render.js';
import {
    deleteAllSessions,
    deleteSessions,
    loadIndex,
    loadSession,
    type Lock,
    type StorageLike,
} from './storage.js';
import type {Session} from './types.js';

type PageDeps = {
    storage: StorageLike;
    lock: Lock;
    list: HTMLElement;
    detail: HTMLElement;
    deleteAll: HTMLButtonElement;
    status: HTMLElement;
    confirm: (message: string) => boolean;
    download: (fileName: string, text: string) => void;
    copyCode: (code: string) => Promise<void>;
    isRecording: () => Promise<boolean>;
    /**
    Pad URL whose newest session to show first (the side panel's ?pad=).
    */
    initialPad?: string;
};

function sessionRevision(s: Session): string {
    return `${s.id}\0${s.lastActivityAt}\0${s.nextSeq}\0${s.reviews.length}\0${s.snapshots.length}\0${s.language}\0${s.problem}`;
}

/**
Offers `text` as a file download: a Blob URL on a temporary link (no "downloads" permission needed).
*/
export function downloadText(fileName: string, text: string, doc: Document = document): void {
    const url = URL.createObjectURL(new Blob([text], {type: 'text/markdown;charset=utf-8'}));
    const a = doc.createElement('a');
    a.href = url;
    a.download = fileName;
    a.hidden = true;
    doc.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => {
        URL.revokeObjectURL(url);
    }, 10_000);
}

export function createHistoryPage(deps: PageDeps) {
    let selected: string | undefined;
    let session: Session | undefined;
    let view: ViewState = {open: new Set(), modes: new Map()};
    let renders = 0;
    let hasRenderedDetail = false;
    let lastDetailRev: string | null = null;

    async function refresh(): Promise<void> {
        const run = ++renders;
        const index = await loadIndex(deps.storage);
        const metas = sortSessions(Object.values(index));
        let nextSelected = selected;
        if ((nextSelected === undefined || !Object.hasOwn(index, nextSelected)) && deps.initialPad !== undefined) {
            nextSelected = metas.find(m => m.padUrl === deps.initialPad)?.id;
        }

        if (nextSelected === undefined || !Object.hasOwn(index, nextSelected)) {
            nextSelected = metas[0]?.id;
        }

        const loaded = nextSelected === undefined ? undefined : await loadSession(deps.storage, nextSelected);
        const isRecording = await deps.isRecording().catch(() => true);
        if (run !== renders) {
            return; // A newer refresh started while this one loaded
        }

        selected = nextSelected;
        if (loaded?.id !== session?.id) {
            view = {open: new Set(), modes: new Map()};
        }

        session = loaded;
        renderList(deps.list, metas, selected, id => {
            selected = id;
            void refresh();
        });
        deps.list.closest('.layout')?.classList.toggle('is-empty', metas.length === 0);
        deps.deleteAll.disabled = metas.length === 0;
        deps.status.textContent = isRecording ? '' : 'Recording is off (Options → Record code history). Nothing new is recorded.';
        const nextRev = session ? sessionRevision(session) : null;
        if (hasRenderedDetail && nextRev === lastDetailRev) {
            return;
        }

        hasRenderedDetail = true;
        lastDetailRev = nextRev;
        if (session) {
            renderSession(deps.detail, session, {onExport: exportSession, onDelete: deleteSession, onCopy: deps.copyCode}, view);
        } else {
            clearSession(deps.detail);
            const empty = document.createElement('p');
            empty.className = 'empty';
            empty.textContent = 'No sessions yet. The code and reviews of each pad you open are recorded here.';
            deps.detail.replaceChildren(empty);
        }
    }

    function exportSession(): void {
        if (session) {
            deps.download(exportFileName(session), sessionMarkdown(session));
        }
    }

    function deleteSession(): void {
        const id = session?.id;
        if (id === undefined || !deps.confirm('Delete this session from the history?')) {
            return;
        }

        void deps.lock(async () => deleteSessions(deps.storage, [id])).then(async () => refresh());
    }

    function deleteAll(): void {
        if (!deps.confirm('Delete the whole history? This cannot be undone.')) {
            return;
        }

        void deps.lock(async () => deleteAllSessions(deps.storage)).then(async () => refresh());
    }

    deps.deleteAll.addEventListener('click', deleteAll);
    return {
        refresh,
        get selectedId() {
            return selected;
        },
    };
}
