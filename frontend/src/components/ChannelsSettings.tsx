import React, { useCallback, useEffect, useState } from 'react';
import { UI } from './workspace-ui';
import { cn } from '@/lib/utils';
import { Loader2, Plus, QrCode, Trash2 } from 'lucide-react';
import QRCode from 'qrcode';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useLanguage, type Language } from '../context/LanguageContext';
import {
    configureChannelViaRuntime,
    createChannelBindCodeViaRuntime,
    decideChannelAccessViaRuntime,
    disconnectChannelViaRuntime,
    listChannelAccessViaRuntime,
    listChannelsViaRuntime,
    provisionChannelViaRuntime,
    revokeChannelAccessViaRuntime,
    type ChannelAccessView,
    type ChannelStatusView,
    type ReplyDetailView,
} from '../api/runtime-client';

/** How often the page asks for news while someone is scanning. */
const POLL_MS = 2000;

interface PlatformDescriptor {
    name: string;
    bgClass: string;
    glyph: string;
    pitch: string;
    running: string;
    scan: string;
}

const PLATFORM_BRAND: Record<string, { key: 'weixin' | 'feishu'; bgClass: string }> = {
    weixin: {
        key: 'weixin',
        // eslint-disable-next-line no-restricted-syntax -- WeChat's own brand colour, not ours.
        bgClass: 'bg-[#07C160]',
    },
    feishu: {
        key: 'feishu',
        // eslint-disable-next-line no-restricted-syntax -- Feishu's own brand colour, not ours.
        bgClass: 'bg-[#3370FF]',
    },
};

const platformOf = (channel: Pick<ChannelStatusView, 'id' | 'label'>, t: (key: string) => string): PlatformDescriptor => {
    const brand = PLATFORM_BRAND[channel.id];
    if (brand) {
        return {
            name: t(`channels.platform.${brand.key}.name`),
            bgClass: brand.bgClass,
            glyph: t(`channels.platform.${brand.key}.glyph`),
            pitch: t(`channels.platform.${brand.key}.pitch`),
            running: t(`channels.platform.${brand.key}.running`),
            scan: t(`channels.platform.${brand.key}.scan`),
        };
    }
    return {
        name: channel.label,
        bgClass: 'bg-muted-foreground',
        glyph: channel.label.slice(0, 1),
        pitch: t('channels.platform.fallback.pitch').replace('{label}', channel.label),
        running: t('channels.platform.fallback.running'),
        scan: t('channels.platform.fallback.scan').replace('{label}', channel.label),
    };
};

const DOT: Record<ChannelStatusView['state'], string> = {
    connected: 'bg-success',
    paused: 'bg-faint',
    provisioning: 'bg-warning',
    failed: 'bg-destructive',
    unconfigured: 'bg-border-strong',
};

const REPLY_DETAIL_VALUES: ReplyDetailView[] = ['summary', 'standard', 'full'];

/** A set-up bot shows in the list; a platform that was never connected is only offered under New bot. */
const isBot = (channel: ChannelStatusView) => channel.state !== 'unconfigured';

const MARK_SIZE: Record<'sm' | 'md' | 'lg', string> = {
    sm: 'size-8 text-sm',
    md: 'size-10 text-base',
    lg: 'size-11 text-lg',
};

const Mark: React.FC<{ channel: Pick<ChannelStatusView, 'id' | 'label'>; size?: 'sm' | 'md' | 'lg' }> = ({ channel, size = 'md' }) => {
    const { t } = useLanguage();
    const platform = platformOf(channel, t);
    return (
        <span aria-hidden="true" className={cn('grid flex-none place-items-center rounded-lg font-semibold text-brand-foreground', MARK_SIZE[size], platform.bgClass)}>
            {platform.glyph}
        </span>
    );
};

const QrLink: React.FC<{ channel: ChannelStatusView; url: string; expiresAt: number }> = ({ channel, url, expiresAt }) => {
    const { t } = useLanguage();
    const [image, setImage] = useState<string>();
    const [now, setNow] = useState(() => Date.now());
    const platform = platformOf(channel, t);
    useEffect(() => {
        let cancelled = false;
        QRCode.toDataURL(url, { margin: 1, width: 200 }).then((data) => { if (!cancelled) setImage(data); }).catch(() => undefined);
        return () => { cancelled = true; };
    }, [url]);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    const seconds = Math.max(0, Math.round((expiresAt - now) / 1000));
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return (
        <div className="flex items-center gap-6 rounded-xl bg-paper p-4 max-[720px]:flex-col max-[720px]:items-start [&_img]:flex-none [&_img]:rounded-lg [&_img]:bg-card [&_img]:shadow-card-selected">
            {image ? <img src={image} width={168} height={168} alt={t('channels.qr.alt').replace('{name}', platform.name)} /> : (
                <span role="status" aria-live="polite" className="inline-flex items-center text-muted-foreground">
                    <Loader2 size={24} className="animate-spin" aria-hidden="true" />
                    <span className="sr-only">{t('channels.qr.loading').replace('{name}', platform.name)}</span>
                </span>
            )}
            <div className="grid gap-1 text-sm leading-[1.7] text-body-strong [&_a]:text-brand">
                <div>{platform.scan}</div>
                {channel.id === 'feishu' && (
                    <div>
                        {t('channels.qr.openFeishuPrefix')}
                        <a href={url} target="_blank" rel="noreferrer">{t('channels.qr.openFeishuLink')}</a>
                        {t('channels.qr.openFeishuSuffix')}
                    </div>
                )}
                <div className="text-ui-sm text-muted-foreground">
                    {seconds > 0
                        ? t('channels.qr.expiresIn').replace('{minutes}', String(minutes)).replace('{seconds}', String(remainingSeconds))
                        : t('channels.qr.expired')}
                </div>
            </div>
        </div>
    );
};

/** One labelled row of a settings card: what it is on the left, the control on the right. */
const Row: React.FC<{ title: string; desc: React.ReactNode; children?: React.ReactNode }> = ({ title, desc, children }) => (
    <div className="flex items-center gap-4 px-5 py-4 max-[720px]:flex-col max-[720px]:items-stretch [&+&]:border-t [&+&]:border-border">
        <div className="min-w-0 flex-1">
            <div className="text-ui-md font-semibold text-foreground">{title}</div>
            <div className="mt-1 text-ui-sm leading-[1.6] text-muted-foreground">{desc}</div>
        </div>
        {children}
    </div>
);

const Panel: React.FC<{ label: string; children: React.ReactNode; className?: string }> = ({ label, children, className }) => (
    <section aria-label={label} className={cn('overflow-hidden rounded-xl border border-border bg-card', className)}>{children}</section>
);

/**
 * Only IM identities linked to an account may use a bot. The code links whoever
 * sends it, in a private chat with the bot, to the account signed in here.
 */
const LinkAccount: React.FC = () => {
    const { t } = useLanguage();
    const [link, setLink] = useState<{ code: string; expiresAt: number }>();
    const [failed, setFailed] = useState(false);
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!link) return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [link]);
    const issue = async () => {
        setFailed(false);
        try {
            setLink(await createChannelBindCodeViaRuntime());
            setNow(Date.now());
        } catch {
            setFailed(true);
        }
    };
    const seconds = link ? Math.max(0, Math.round((link.expiresAt - now) / 1000)) : 0;
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return (
        <Row title={t('channels.link.title')} desc={t('channels.link.desc')}>
            <Button type="button" variant="outline" onClick={() => { void issue(); }}>{link ? t('channels.link.reissue') : t('channels.link.issue')}</Button>
            {(link || failed) && (
                <div className="basis-full max-[720px]:basis-auto">
                    {link && seconds > 0 && (
                        <div className="grid gap-1.5 rounded-xl bg-paper px-4 py-3.5 text-ui-md leading-[1.7] text-body-strong">
                            <div>
                                {t('channels.link.sendPrefix')}
                                <strong>{t('channels.link.privateChat')}</strong>
                                {t('channels.link.sendSuffix')}
                                <code className={cn(UI.code, 'text-ui-lg font-semibold tracking-[0.02em]')}>/bind {link.code}</code>
                            </div>
                            <div className="text-ui-sm text-muted-foreground">
                                {t('channels.link.expiresIn').replace('{minutes}', String(minutes)).replace('{seconds}', String(remainingSeconds))}
                            </div>
                        </div>
                    )}
                    {link && seconds === 0 && <p className={UI.empty}>{t('channels.link.expired')}</p>}
                    {failed && <div role="alert" className={UI.alert} data-tone="error">{t('channels.link.failed')}</div>}
                </div>
            )}
        </Row>
    );
};

/** IM ids are long and opaque; a short form is enough to tell people apart. */
const shortId = (id: string) => id.length > 12 ? `${id.slice(0, 7)}…${id.slice(-4)}` : id;
const when = (at: number, language: Language) => new Date(at).toLocaleString(
    language === 'zh' ? 'zh-CN' : 'en-US',
    { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' },
);

/** Who may use this bot, and who is waiting. Deciding here is the same as tapping the card in the IM. */
const AccessList: React.FC<{ channelId: string; access: ChannelAccessView | undefined; failed: boolean; apply: (action: () => Promise<ChannelAccessView>) => Promise<void> }> = ({ channelId, access, failed, apply }) => {
    const { t, language } = useLanguage();
    const [pendingAction, setPendingAction] = useState<{
        title: string;
        description: string;
        confirmLabel: string;
        destructive?: boolean;
        onConfirm: () => void;
    } | null>(null);

    if (failed && !access) return null;
    const requests = access?.requests.filter((request) => request.requester.channel === channelId) ?? [];
    const members = access?.members.filter((member) => member.actor.channel === channelId) ?? [];
    return (
        <Panel label={t('channels.access.title')}>
            <Row title={t('channels.access.title')} desc={t('channels.access.desc')}>
                <Button type="button" variant="outline" onClick={() => { void apply(listChannelAccessViaRuntime); }}>{t('channels.access.refresh')}</Button>
            </Row>
            <div className="grid gap-4 border-t border-border px-5 py-4">
                {!access ? (
                    <div role="status" aria-live="polite" className="inline-flex items-center text-muted-foreground">
                        <Loader2 size={20} className="animate-spin" aria-hidden="true" />
                        <span className="sr-only">{t('channels.access.loading')}</span>
                    </div>
                ) : (
                    <>
                        <div>
                            <h4 className={UI.subhead}>{t('channels.access.pendingHeading')}</h4>
                            {requests.length === 0 ? <p className={UI.empty}>{t('channels.access.pendingEmpty')}</p> : (
                                <div className="grid gap-2">
                                    {requests.map((request) => (
                                        <div key={request.id} role="group" aria-label={t('channels.access.requestAria').replace('{id}', shortId(request.requester.externalUserId))} className="flex items-center gap-2.5 rounded-xl border border-warning-border bg-warning-soft px-3.5 py-3 max-[720px]:flex-wrap">
                                            <div className="min-w-0 flex-1 text-ui-base text-body-strong">
                                                <div>{shortId(request.requester.externalUserId)} · {request.audience === 'group' ? t('channels.access.audienceGroup') : t('channels.access.audienceDirect')} · {when(request.at, language)}</div>
                                                {request.text && <div className="mt-1 break-all text-muted-foreground">{t('channels.access.quote').replace('{text}', request.text)}</div>}
                                            </div>
                                            <Button
                                                type="button"
                                                size="sm"
                                                onClick={() => setPendingAction({
                                                    title: t('channels.access.allowConfirmTitle'),
                                                    description: t('channels.access.allowConfirmDesc'),
                                                    confirmLabel: t('channels.access.allow'),
                                                    onConfirm: () => { void apply(() => decideChannelAccessViaRuntime(request.id, 'allow')); },
                                                })}
                                            >
                                                {t('channels.access.allow')}
                                            </Button>
                                            <Button type="button" variant="outline" size="sm" onClick={() => { void apply(() => decideChannelAccessViaRuntime(request.id, 'deny')); }}>{t('channels.access.deny')}</Button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                        <div>
                            <h4 className={UI.subhead}>{t('channels.access.membersHeading')}</h4>
                            {members.length === 0 ? <p className={UI.empty}>{t('channels.access.membersEmpty')}</p> : (
                                <table className={UI.table}>
                                    <thead><tr><th>{t('channels.access.colAccount')}</th><th>{t('channels.access.colRole')}</th><th>{t('channels.access.colSince')}</th><th aria-label={t('channels.access.colAction')} /></tr></thead>
                                    <tbody>
                                        {members.map((member) => (
                                            <tr key={`${member.actor.tenant}|${member.actor.externalUserId}`}>
                                                <td className={UI.mono} title={member.actor.externalUserId}>{shortId(member.actor.externalUserId)}</td>
                                                <td><span className={UI.pill}>{member.role === 'account' ? t('channels.access.roleAccount') : t('channels.access.roleGuest')}</span></td>
                                                <td>{when(member.since, language)}</td>
                                                <td className={UI.tableAction}>
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="sm"
                                                        className="text-destructive hover:border-destructive-border hover:bg-destructive-soft hover:text-destructive"
                                                        onClick={() => setPendingAction({
                                                            title: t('channels.access.revokeConfirmTitle'),
                                                            description: t('channels.access.revokeConfirmDesc'),
                                                            confirmLabel: t('channels.access.revoke'),
                                                            destructive: true,
                                                            onConfirm: () => { void apply(() => revokeChannelAccessViaRuntime(member.actor)); },
                                                        })}
                                                    >
                                                        {t('channels.access.revoke')}
                                                    </Button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                        </div>
                        {failed && <div role="alert" className={UI.alert} data-tone="error">{t('channels.access.failed')}</div>}
                    </>
                )}
            </div>
            <Dialog open={pendingAction !== null} onOpenChange={(open) => { if (!open) setPendingAction(null); }}>
                <DialogContent overlayClassName="z-modal bg-overlay backdrop-blur-[4px] motion-reduce:animate-none" className="z-modal sm:max-w-md">
                    {pendingAction && (
                        <>
                            <DialogHeader>
                                <DialogTitle>{pendingAction.title}</DialogTitle>
                                <DialogDescription>{pendingAction.description}</DialogDescription>
                            </DialogHeader>
                            <DialogFooter>
                                <Button type="button" variant="outline" onClick={() => setPendingAction(null)}>{t('common.cancel')}</Button>
                                <Button
                                    type="button"
                                    variant={pendingAction.destructive ? 'destructive' : 'default'}
                                    onClick={() => {
                                        const runConfirm = pendingAction.onConfirm;
                                        setPendingAction(null);
                                        runConfirm();
                                    }}
                                >
                                    {pendingAction.confirmLabel}
                                </Button>
                            </DialogFooter>
                        </>
                    )}
                </DialogContent>
            </Dialog>
        </Panel>
    );
};

/** Under New bot: one card per platform; a platform that already has a bot says so. */
const Picker: React.FC<{ channels: ChannelStatusView[]; busy: string | undefined; onPick: (channelId: string) => void }> = ({ channels, busy, onPick }) => {
    const { t } = useLanguage();
    return (
        <div className={UI.stack}>
            <div>
                <h3 className="m-0 text-ui-lg font-[650] text-foreground">{t('channels.picker.title')}</h3>
                <p className={cn(UI.cardDesc, 'mt-1')}>{t('channels.picker.desc')}</p>
            </div>
            <div className="grid gap-3">
                {channels.filter((channel) => channel.provisionable).map((channel) => {
                    const platform = platformOf(channel, t);
                    const exists = isBot(channel);
                    return (
                        <Button
                            key={channel.id}
                            type="button"
                            variant="unstyled"
                            size="none"
                            disabled={exists || busy === channel.id}
                            onClick={() => onPick(channel.id)}
                            className="flex cursor-pointer items-center gap-4 rounded-xl border border-border bg-card px-5 py-4 text-left [font:inherit] transition-[border-color,box-shadow] enabled:hover:border-border-strong enabled:hover:shadow-card-hover disabled:cursor-default disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                        >
                            <Mark channel={channel} size="md" />
                            <span className="min-w-0 flex-1">
                                <span className="block text-ui-md font-semibold text-foreground">{platform.name}</span>
                                <span className="mt-0.5 block text-ui-sm leading-[1.6] text-muted-foreground">{platform.pitch}</span>
                            </span>
                            <span className="flex-none text-ui-sm font-semibold text-brand">
                                {busy === channel.id ? (
                                    <span role="status" aria-live="polite" className="inline-flex items-center">
                                        <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                                        <span className="sr-only">{t('channels.picker.connecting').replace('{name}', platform.name)}</span>
                                    </span>
                                ) : exists ? <span className="text-muted-foreground">{t('channels.picker.added')}</span> : t('channels.picker.scanToConnect')}
                            </span>
                        </Button>
                    );
                })}
            </div>
        </div>
    );
};

const BotDetail: React.FC<{
    channel: ChannelStatusView;
    busy: boolean;
    access: ChannelAccessView | undefined;
    accessFailed: boolean;
    applyAccess: (action: () => Promise<ChannelAccessView>) => Promise<void>;
    onRescan: () => void;
    onDelete: () => void;
    onConfigure: (settings: { enabled?: boolean; replyDetail?: ReplyDetailView }) => void;
}> = ({ channel, busy, access, accessFailed, applyAccess, onRescan, onDelete, onConfigure }) => {
    const { t } = useLanguage();
    const platform = platformOf(channel, t);
    const settings = channel.settings;
    const statusLine = channel.state === 'connected' ? platform.running
        : channel.state === 'paused' ? t('channels.statusLine.paused')
            : channel.state === 'provisioning' ? t('channels.statusLine.provisioning')
                : channel.state === 'failed' ? t('channels.statusLine.failed') : t('channels.statusLine.unconfigured');
    const replyDetails = REPLY_DETAIL_VALUES.map((value) => ({
        value,
        label: t(`channels.replyDetail.${value}.label`),
        hint: t(`channels.replyDetail.${value}.hint`),
    }));
    const detail = replyDetails.find((item) => item.value === settings?.replyDetail) ?? replyDetails[1]!;
    const commands: Array<[string, string]> = [
        ['/new', t('channels.command.new')],
        ['/status', t('channels.command.status')],
        [t('channels.command.detailArgs'), t('channels.command.detail')],
        ['/help', t('channels.command.help')],
    ];
    return (
        <div className={cn(UI.stack, UI.enter)}>
            <div className="flex items-center gap-4 px-1">
                <Mark channel={channel} size="lg" />
                <div className="min-w-0 flex-1">
                    <h3 className="m-0 text-ui-lg font-[650] text-foreground">{t('channels.botTitle').replace('{name}', platform.name)}</h3>
                    <p className="m-0 mt-1 flex items-center gap-2 text-ui-base text-muted-foreground">
                        <span className={cn('size-[7px] flex-none rounded-full', DOT[channel.state])} aria-hidden="true" />
                        {statusLine}
                    </p>
                </div>
                {settings && (
                    <Switch
                        checked={settings.enabled}
                        aria-label={settings.enabled ? t('channels.detail.disableBot') : t('channels.detail.enableBot')}
                        title={settings.enabled ? t('channels.detail.disableBot') : t('channels.detail.enableBot')}
                        disabled={busy}
                        onCheckedChange={(checked) => onConfigure({ enabled: checked })}
                    />
                )}
            </div>

            <Panel label={t('channels.detail.linkedTitle')}>
                <Row title={t('channels.detail.linkedTitle')} desc={t('channels.detail.linkedDesc')}>
                    <div className="flex items-center gap-2.5">
                        {channel.state === 'connected' && <span className={UI.pill} data-tone="ok">{t('channels.detail.pillConnected')}</span>}
                        {channel.state === 'paused' && <span className={UI.pill} data-tone="idle">{t('channels.detail.pillPaused')}</span>}
                        {channel.state === 'failed' && <span className={UI.pill} data-tone="error">{t('channels.detail.pillFailed')}</span>}
                        {channel.provisionable && (
                            <>
                                <Button type="button" variant="outline" disabled={busy} busy={busy} onClick={onRescan}>
                                    {!busy && <QrCode size={15} aria-hidden="true" />}
                                    {t('channels.detail.rescan')}
                                </Button>
                                <span role="status" aria-live="polite" className="sr-only">
                                    {busy ? t('channels.detail.rescanLoading') : ''}
                                </span>
                            </>
                        )}
                    </div>
                </Row>
                <div className="grid gap-2.5 border-t border-border px-5 py-4">
                    {channel.provisioning && channel.state === 'provisioning' && <QrLink channel={channel} url={channel.provisioning.url} expiresAt={channel.provisioning.expiresAt} />}
                    {channel.state !== 'provisioning' && (
                        <div className="rounded-xl bg-paper px-4 py-3 text-ui-base leading-[1.7] text-body-strong">
                            {t('channels.detail.firstMessageHint').replace('{name}', platform.name)}
                        </div>
                    )}
                    {channel.message && <div role="alert" className={UI.alert} data-tone="error">{channel.message}</div>}
                    {channel.warnings?.map((warning) => (
                        <div key={warning} role="status" className={UI.alert} data-tone="warn">{t('channels.detail.warningPrefix').replace('{warning}', warning)}</div>
                    ))}
                </div>
            </Panel>

            {settings && (
                <Panel label={t('channels.detail.replySettings')}>
                    <Row title={t('channels.detail.replyDetail')} desc={detail.hint}>
                        <NativeSelect
                            aria-label={t('channels.detail.replyDetail')}
                            className="w-[180px] max-[720px]:w-full"
                            value={settings.replyDetail}
                            disabled={busy}
                            onChange={(event) => onConfigure({ replyDetail: event.target.value as ReplyDetailView })}
                        >
                            {replyDetails.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                        </NativeSelect>
                    </Row>
                    <Row title={t('channels.detail.commands')} desc={(
                        <span className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                            {commands.map(([command, meaning]) => (
                                <React.Fragment key={command}>
                                    <code className={cn(UI.code, 'w-fit')}>{command}</code>
                                    <span>{meaning}</span>
                                </React.Fragment>
                            ))}
                        </span>
                    )} />
                    <LinkAccount />
                </Panel>
            )}

            {settings && <AccessList channelId={channel.id} access={access} failed={accessFailed} apply={applyAccess} />}

            <Panel label={t('channels.detail.deleteTitle')}>
                <Row title={t('channels.detail.deleteTitle')} desc={t('channels.detail.deleteDesc')}>
                    <Button type="button" variant="destructive" disabled={busy} onClick={onDelete}>
                        <Trash2 size={15} aria-hidden="true" />
                        {t('channels.detail.deleteTitle')}
                    </Button>
                </Row>
            </Panel>
        </div>
    );
};

/** Settings page for chat bots: a list of bots, one bot's details beside it, and New bot for the platforms not yet connected. Credentials never reach the page. */
const ChannelsSettings: React.FC = () => {
    const { t } = useLanguage();
    const [channels, setChannels] = useState<ChannelStatusView[]>();
    const [unavailable, setUnavailable] = useState(false);
    const [busy, setBusy] = useState<string>();
    const [failure, setFailure] = useState<string>();
    /** The bot shown on the right, or 'new' for the platform picker; undefined follows the list. */
    const [selected, setSelected] = useState<string>();
    const [access, setAccess] = useState<ChannelAccessView>();
    const [accessFailed, setAccessFailed] = useState(false);
    const [pendingDeleteChannel, setPendingDeleteChannel] = useState<ChannelStatusView | null>(null);

    const refresh = useCallback(async () => {
        try {
            setChannels(await listChannelsViaRuntime());
            setUnavailable(false);
        } catch {
            setUnavailable(true);
        }
    }, []);

    const applyAccess = useCallback(async (action: () => Promise<ChannelAccessView>) => {
        try {
            setAccess(await action());
            setAccessFailed(false);
        } catch {
            setAccessFailed(true);
        }
    }, []);

    useEffect(() => { void refresh(); }, [refresh]);
    useEffect(() => { void applyAccess(listChannelAccessViaRuntime); }, [applyAccess]);

    const scanning = channels?.some((channel) => channel.state === 'provisioning') ?? false;
    useEffect(() => {
        if (!scanning) return;
        const timer = setInterval(() => { void refresh(); }, POLL_MS);
        return () => clearInterval(timer);
    }, [scanning, refresh]);

    const run = async (channelId: string, action: () => Promise<ChannelStatusView[]>) => {
        setBusy(channelId);
        setFailure(undefined);
        try {
            setChannels(await action());
        } catch {
            setFailure(t('channels.actionFailed'));
            await refresh();
        } finally {
            setBusy(undefined);
        }
    };

    if (unavailable) {
        return <p className={cn(UI.lead, 'mx-auto w-full max-w-[640px]')}>{t('channels.unavailable')}</p>;
    }
    if (!channels) {
        return (
            <div role="status" aria-live="polite" className="mx-auto flex items-center justify-center text-muted-foreground">
                <Loader2 size={20} className="animate-spin" aria-hidden="true" />
                <span className="sr-only">{t('channels.loadingChannels')}</span>
            </div>
        );
    }

    const bots = channels.filter(isBot);
    const current = selected === 'new' ? undefined : bots.find((bot) => bot.id === selected) ?? bots[0];

    return (
        <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4">
            <p className={UI.lead}>{t('channels.lead')}</p>
            <div className="grid grid-cols-[248px_minmax(0,1fr)] items-start gap-4 max-[900px]:grid-cols-1">
                <nav aria-label={t('channels.navLabel')} className="grid gap-1.5 rounded-xl border border-border bg-paper p-2">
                    <Button
                        type="button"
                        variant="outline"
                        className={cn('w-full justify-start', !current && 'border-border-strong bg-card')}
                        aria-current={!current ? 'page' : undefined}
                        onClick={() => setSelected('new')}
                    >
                        <Plus size={15} aria-hidden="true" />
                        {t('channels.newBot')}
                    </Button>
                    {bots.length === 0 && <p className="m-0 px-2.5 py-3 text-ui-sm leading-[1.6] text-muted-foreground">{t('channels.noBots')}</p>}
                    {bots.map((bot) => {
                        const active = current?.id === bot.id;
                        return (
                            <Button
                                key={bot.id}
                                type="button"
                                variant="unstyled"
                                size="none"
                                aria-current={active ? 'page' : undefined}
                                onClick={() => setSelected(bot.id)}
                                className={cn(
                                    'flex w-full cursor-pointer items-center gap-3 rounded-lg border border-transparent bg-transparent px-2.5 py-2.5 text-left [font:inherit] transition-colors hover:bg-card focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand',
                                    active && 'border-border bg-card shadow-sm',
                                )}
                            >
                                <Mark channel={bot} size="sm" />
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-semibold text-foreground">{t('channels.botTitle').replace('{name}', platformOf(bot, t).name)}</span>
                                    <span className="block text-ui-xs text-muted-foreground">{t(`channels.state.${bot.state}`)}</span>
                                </span>
                                <span className={cn('size-2 flex-none rounded-full', DOT[bot.state])} aria-hidden="true" />
                            </Button>
                        );
                    })}
                </nav>

                <div className="min-w-0">
                    {failure && <div role="alert" className={cn(UI.alert, 'mb-4')} data-tone="error">{failure}</div>}
                    {current ? (
                        <BotDetail
                            key={current.id}
                            channel={current}
                            busy={busy === current.id}
                            access={access}
                            accessFailed={accessFailed}
                            applyAccess={applyAccess}
                            onRescan={() => { void run(current.id, () => provisionChannelViaRuntime(current.id)); }}
                            onDelete={() => setPendingDeleteChannel(current)}
                            onConfigure={(settings) => { void run(current.id, () => configureChannelViaRuntime(current.id, settings)); }}
                        />
                    ) : (
                        <Picker
                            channels={channels}
                            busy={busy}
                            onPick={(channelId) => {
                                setSelected(channelId);
                                void run(channelId, () => provisionChannelViaRuntime(channelId));
                            }}
                        />
                    )}
                </div>
            </div>
            <Dialog open={pendingDeleteChannel !== null} onOpenChange={(open) => { if (!open) setPendingDeleteChannel(null); }}>
                <DialogContent overlayClassName="z-modal bg-overlay backdrop-blur-[4px] motion-reduce:animate-none" className="z-modal sm:max-w-md">
                    {pendingDeleteChannel && (
                        <>
                            <DialogHeader>
                                <DialogTitle>{t('channels.deleteDialog.title').replace('{name}', platformOf(pendingDeleteChannel, t).name)}</DialogTitle>
                                <DialogDescription>{t('channels.deleteDialog.desc').replace('{name}', platformOf(pendingDeleteChannel, t).name)}</DialogDescription>
                            </DialogHeader>
                            <DialogFooter>
                                <Button type="button" variant="outline" onClick={() => setPendingDeleteChannel(null)}>{t('common.cancel')}</Button>
                                <Button
                                    type="button"
                                    variant="destructive"
                                    onClick={() => {
                                        const channelToDelete = pendingDeleteChannel;
                                        setPendingDeleteChannel(null);
                                        setSelected(undefined);
                                        void run(channelToDelete.id, async () => {
                                            const next = await disconnectChannelViaRuntime(channelToDelete.id);
                                            await applyAccess(listChannelAccessViaRuntime);
                                            return next;
                                        });
                                    }}
                                >
                                    {t('channels.deleteDialog.confirm')}
                                </Button>
                            </DialogFooter>
                        </>
                    )}
                </DialogContent>
            </Dialog>
        </div>
    );
};

export default ChannelsSettings;
