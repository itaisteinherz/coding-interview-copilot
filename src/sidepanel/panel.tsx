import type {ComponentChildren} from 'preact';
import {useState} from 'preact/hooks';
import type {Pack} from '../shared/pack.js';
import type {PanelState} from '../shared/types.js';
import {AskTab} from './ask.js';
import {Header} from './header.js';
import {announcement, ReviewTab} from './review.js';
import {SetupTab, type PanelSettings} from './setup.js';
import {TAB_NAMES, TabList, type TabName} from './tabs.js';
import type {Jump} from './ui.js';

export type PanelActions = {
    analyze(): void;
    openOptions(): void;
    openHistory(): void;
    setProblem(text: string): void;
    setPack(packId: string | null): void;
    ask(question: string, isAsked: boolean): void;
};

type PanelProps = {
    state: PanelState;
    settings: PanelSettings | null;
    packs: Pack[];
    jump: Jump;
    actions: PanelActions;
    /**
    Where the selected tab is remembered (localStorage); blocked site data means it is not.
    */
    tabKey: string;
};

/**
The whole panel: header and tabs, the three tab panels (only the selected one shows), and the polite live region.
*/
export function Panel({
    state, settings, packs, jump, actions, tabKey,
}: PanelProps) {
    const [selected, setSelected] = useState<TabName>(() => {
        try {
            const saved = localStorage.getItem(tabKey);
            return TAB_NAMES.find(name => name === saved) ?? 'review';
        } catch {
            return 'review';
        }
    });

    function select(name: TabName) {
        setSelected(name);
        try {
            localStorage.setItem(tabKey, name);
        } catch {
            // Not remembered; the selection itself still works
        }
    }

    const panels: Record<TabName, ComponentChildren> = {
        review: (
            <ReviewTab
                state={state}
                jump={jump}
                onAnalyze={actions.analyze}
                onOpenOptions={actions.openOptions}
                onOpenHistory={actions.openHistory}
                onShowAsk={() => {
                    select('ask');
                    document.querySelector<HTMLElement>('#tab-ask')?.focus();
                }}
            />
        ),
        ask: <AskTab state={state} jump={jump} onAsk={actions.ask}/>,
        setup: (
            <SetupTab
                state={state}
                settings={settings}
                packs={packs}
                onProblem={actions.setProblem}
                onPack={actions.setPack}
                onOpenHistory={actions.openHistory}
                onOpenOptions={actions.openOptions}
            />
        ),
    };
    return (
        <>
            <header class='top'>
                <Header state={state} scale={settings?.scoreScale} onAnalyze={actions.analyze} onOpenHistory={actions.openHistory} onOpenOptions={actions.openOptions}/>
                <TabList selected={selected} onSelect={select} state={state}/>
            </header>
            <main>
                {TAB_NAMES.map(name => (
                    <section key={name} id={`panel-${name}`} aria-labelledby={`tab-${name}`} hidden={name !== selected} role='tabpanel' tabIndex={0}>
                        {panels[name]}
                    </section>
                ))}
            </main>
            <div id='live' class='sr-only' aria-live='polite'>{announcement(state)}</div>
        </>
    );
}
