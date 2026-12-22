import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LanguageProvider } from '../../context/LanguageContext';

const api = vi.hoisted(() => ({
    listChannelsViaRuntime: vi.fn(),
    provisionChannelViaRuntime: vi.fn(),
    disconnectChannelViaRuntime: vi.fn(),
    configureChannelViaRuntime: vi.fn(),
    createChannelBindCodeViaRuntime: vi.fn(),
    listChannelAccessViaRuntime: vi.fn(),
    decideChannelAccessViaRuntime: vi.fn(),
    revokeChannelAccessViaRuntime: vi.fn(),
}));
vi.mock('../../api/runtime-client', () => api);
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async (url: string) => `data:image/png;base64,${btoa(url)}`) } }));

import ChannelsSettings from '../ChannelsSettings';

const feishu = { id: 'feishu', label: '飞书', provisionable: true };
const weixin = { id: 'weixin', label: '微信', provisionable: true };
const on = { enabled: true, replyDetail: 'standard' as const };

describe('ChannelsSettings', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.removeItem('app_language');
        api.listChannelAccessViaRuntime.mockResolvedValue({ members: [], requests: [] });
    });

    afterEach(() => {
        localStorage.removeItem('app_language');
    });

    it('starts at 新建机器人 when there is no bot, and scans to connect the platform picked', async () => {
        api.listChannelsViaRuntime.mockResolvedValueOnce([{ ...feishu, state: 'unconfigured' }, { ...weixin, state: 'unconfigured' }]);
        api.provisionChannelViaRuntime.mockResolvedValueOnce([{ ...feishu, state: 'provisioning', provisioning: { url: 'https://accounts.feishu.cn/x', expiresAt: Date.now() + 600_000 } }, { ...weixin, state: 'unconfigured' }]);
        render(<ChannelsSettings />);
        expect(await screen.findByText('还没有机器人。')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /飞书.*扫码接入/ }));
        expect(api.provisionChannelViaRuntime).toHaveBeenCalledWith('feishu');
        expect(await screen.findByRole('img', { name: '用飞书扫码接入' })).toHaveAttribute('src', `data:image/png;base64,${btoa('https://accounts.feishu.cn/x')}`);
        expect(screen.getByText(/在本机飞书中打开/)).toBeInTheDocument();

        api.listChannelsViaRuntime.mockResolvedValue([{ ...feishu, state: 'connected', settings: on, warnings: ['把订阅方式改为长连接'] }, { ...weixin, state: 'unconfigured' }]);
        await waitFor(() => expect(screen.getByText('飞书长连接运行中。')).toBeInTheDocument(), { timeout: 4000 });
        expect(screen.getByText(/还差一步：把订阅方式改为长连接/)).toBeInTheDocument();
        expect(screen.getByText(/第一条消息会收到欢迎和命令说明/)).toBeInTheDocument();
        expect(within(screen.getByRole('navigation', { name: '机器人列表' })).getByText('飞书机器人')).toBeInTheDocument();
    });

    it('offers only platforms without a bot under 新建机器人', async () => {
        api.listChannelsViaRuntime.mockResolvedValue([{ ...feishu, state: 'connected', settings: on }, { ...weixin, state: 'unconfigured' }]);
        render(<ChannelsSettings />);
        fireEvent.click(await screen.findByRole('button', { name: '新建机器人' }));
        expect(screen.getByRole('button', { name: /飞书.*已添加/ })).toBeDisabled();
        expect(screen.getByRole('button', { name: /微信.*扫码接入/ })).toBeEnabled();
    });

    it('switches a bot off and on, and changes its reply detail', async () => {
        api.listChannelsViaRuntime.mockResolvedValueOnce([{ ...weixin, state: 'connected', settings: on }]);
        api.configureChannelViaRuntime.mockResolvedValueOnce([{ ...weixin, state: 'paused', settings: { ...on, enabled: false } }]);
        render(<ChannelsSettings />);
        const toggle = await screen.findByRole('switch', { name: '停用机器人' });
        await act(async () => { fireEvent.click(toggle); });
        expect(api.configureChannelViaRuntime).toHaveBeenCalledWith('weixin', { enabled: false });
        expect(screen.getByText(/已停用：不再接收消息/)).toBeInTheDocument();
        expect(screen.getByRole('switch', { name: '启用机器人' })).toHaveAttribute('aria-checked', 'false');

        api.configureChannelViaRuntime.mockResolvedValueOnce([{ ...weixin, state: 'paused', settings: { enabled: false, replyDetail: 'summary' } }]);
        await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: '回复详细度' }), { target: { value: 'summary' } }); });
        expect(api.configureChannelViaRuntime).toHaveBeenLastCalledWith('weixin', { replyDetail: 'summary' });
        expect(screen.getByText('只在完成后发最终答案，消息最少。')).toBeInTheDocument();
    });

    it('deletes a bot only after confirmation', async () => {
        api.listChannelsViaRuntime.mockResolvedValueOnce([{ ...feishu, state: 'connected', settings: on }]);
        api.disconnectChannelViaRuntime.mockResolvedValueOnce([{ ...feishu, state: 'unconfigured' }]);
        render(<ChannelsSettings />);
        const button = await screen.findByRole('button', { name: '删除机器人' });
        fireEvent.click(button);
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
        expect(api.disconnectChannelViaRuntime).not.toHaveBeenCalled();

        fireEvent.click(button);
        const confirmDialog = await screen.findByRole('dialog');
        await act(async () => { fireEvent.click(within(confirmDialog).getByRole('button', { name: '确认删除' })); });
        expect(api.disconnectChannelViaRuntime).toHaveBeenCalledWith('feishu');
        expect(await screen.findByText('还没有机器人。')).toBeInTheDocument();
    });

    it('shows a one-time code to send privately to the bot', async () => {
        api.listChannelsViaRuntime.mockResolvedValueOnce([{ ...feishu, state: 'connected', settings: on }]);
        api.createChannelBindCodeViaRuntime.mockResolvedValueOnce({ code: '042195', expiresAt: Date.now() + 600_000 });
        render(<ChannelsSettings />);
        fireEvent.click(await screen.findByRole('button', { name: '获取绑定码' }));
        expect(await screen.findByText('/bind 042195')).toBeInTheDocument();
        expect(screen.getByText(/不要发到群里/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '重新获取' })).toBeInTheDocument();
    });

    it("lets a signed-in user decide this bot's waiting requests and revoke its members", async () => {
        const carol = { channel: 'feishu', tenant: 't1', externalUserId: 'ou_ca23d94d08c1f8dd0cd860ecb98e1747' };
        api.listChannelsViaRuntime.mockResolvedValueOnce([{ ...feishu, state: 'connected', settings: on }]);
        api.listChannelAccessViaRuntime.mockResolvedValue({
            members: [
                { actor: { channel: 'feishu', tenant: 't1', externalUserId: 'ou_admin' }, role: 'account', since: 1 },
                { actor: { channel: 'weixin', tenant: 'b', externalUserId: 'wx_other' }, role: 'account', since: 1 },
            ],
            requests: [{ id: 'req-1', requester: carol, audience: 'group', text: '上月销售额', at: 2 }],
        });
        api.decideChannelAccessViaRuntime.mockResolvedValueOnce({ members: [{ actor: carol, role: 'guest', since: 3 }], requests: [] });
        render(<ChannelsSettings />);
        expect(await screen.findByText('“上月销售额”')).toBeInTheDocument();
        expect(screen.getAllByText('账号成员')).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', { name: '允许' }));
        const allowDialog = await screen.findByRole('dialog');
        await act(async () => { fireEvent.click(within(allowDialog).getByRole('button', { name: '允许' })); });
        expect(api.decideChannelAccessViaRuntime).toHaveBeenCalledWith('req-1', 'allow');
        expect(await screen.findByText('访客')).toBeInTheDocument();
        expect(screen.getByText('没有待处理的申请。')).toBeInTheDocument();

        api.revokeChannelAccessViaRuntime.mockResolvedValueOnce({ members: [], requests: [] });
        fireEvent.click(screen.getByRole('button', { name: '撤销' }));
        const revokeDialog = await screen.findByRole('dialog');
        await act(async () => { fireEvent.click(within(revokeDialog).getByRole('button', { name: '撤销' })); });
        expect(api.revokeChannelAccessViaRuntime).toHaveBeenCalledWith(carol);
    });

    it('says so when this host has no channels', async () => {
        api.listChannelsViaRuntime.mockRejectedValueOnce(new Error('DataAgent HTTP command failed: 400'));
        render(<ChannelsSettings />);
        expect(await screen.findByText(/没有启用消息渠道/)).toBeInTheDocument();
    });

    it.each([
        {
            lang: 'zh' as const,
            feishuChannel: feishu,
            weixinChannel: weixin,
            loadingChannels: '正在加载消息渠道…',
            loadingAccess: '正在加载授权名单…',
            rescanButton: '重新扫码',
            rescanLoading: '正在重新获取二维码…',
            qrLoading: '正在生成飞书二维码…',
            qrAlt: '用飞书扫码接入',
            pickWeixinButton: /微信.*扫码接入/,
            pickWeixinLoading: '正在接入微信…',
            forbidCjk: false,
        },
        {
            lang: 'en' as const,
            feishuChannel: { id: 'feishu', label: 'Feishu', provisionable: true },
            weixinChannel: { id: 'weixin', label: 'WeChat', provisionable: true },
            loadingChannels: 'Loading messaging channels…',
            loadingAccess: 'Loading access list…',
            rescanButton: 'Rescan QR',
            rescanLoading: 'Refreshing QR code…',
            qrLoading: 'Generating Feishu QR code…',
            qrAlt: 'Scan with Feishu to connect',
            pickWeixinButton: /WeChat.*Scan to connect/,
            pickWeixinLoading: 'Connecting WeChat…',
            forbidCjk: true,
        },
    ])('exposes localized polite role=status announcements and accessible names for all loading states in $lang', async ({
        lang,
        feishuChannel,
        weixinChannel,
        loadingChannels,
        loadingAccess,
        rescanButton,
        rescanLoading,
        qrLoading,
        qrAlt,
        pickWeixinButton,
        pickWeixinLoading,
        forbidCjk,
    }) => {
        localStorage.setItem('app_language', lang);
        const assertNoCjk = (container: HTMLElement) => {
            if (forbidCjk) {
                expect(container.textContent ?? '').not.toMatch(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/);
            }
        };

        // 1. Initial channel list loading
        let resolveChannels!: (value: unknown) => void;
        api.listChannelsViaRuntime.mockReturnValueOnce(new Promise((resolve) => { resolveChannels = resolve; }));
        // 2. Access list loading
        let resolveAccess!: (value: unknown) => void;
        api.listChannelAccessViaRuntime.mockReturnValueOnce(new Promise((resolve) => { resolveAccess = resolve; }));

        const { container, unmount } = render(
            <LanguageProvider>
                <ChannelsSettings />
            </LanguageProvider>,
        );
        expect(screen.getByRole('status')).toHaveTextContent(loadingChannels);
        assertNoCjk(container);

        // Resolve channels with a connected bot -> AccessList spinner shows
        await act(async () => {
            resolveChannels([{ ...feishuChannel, state: 'connected', settings: on }, { ...weixinChannel, state: 'unconfigured' }]);
        });
        expect(screen.getAllByRole('status').some((node) => node.textContent === loadingAccess)).toBe(true);
        assertNoCjk(container);

        await act(async () => {
            resolveAccess({ members: [], requests: [] });
        });

        // 3. BotDetail rescan spinner while busy
        let resolveRescan!: (value: unknown) => void;
        api.provisionChannelViaRuntime.mockReturnValueOnce(new Promise((resolve) => { resolveRescan = resolve; }));
        const rescanBtn = screen.getByRole('button', { name: rescanButton });
        fireEvent.click(rescanBtn);
        expect(rescanBtn).toBeDisabled();
        expect(screen.getAllByRole('status').some((node) => node.textContent === rescanLoading)).toBe(true);
        assertNoCjk(container);

        // 4. QrLink spinner before QR image finishes generating
        const QRCode = (await import('qrcode')).default;
        let resolveQr!: (value: string) => void;
        vi.mocked(QRCode.toDataURL).mockReturnValueOnce(new Promise((resolve) => { resolveQr = resolve; }) as never);
        await act(async () => {
            resolveRescan([{ ...feishuChannel, state: 'provisioning', provisioning: { url: 'https://accounts.feishu.cn/qr', expiresAt: Date.now() + 600_000 } }, { ...weixinChannel, state: 'unconfigured' }]);
        });
        expect(screen.getAllByRole('status').some((node) => node.textContent === qrLoading)).toBe(true);
        assertNoCjk(container);
        await act(async () => { resolveQr('data:image/png;base64,abc'); });
        expect(await screen.findByRole('img', { name: qrAlt })).toBeInTheDocument();
        unmount();

        // 5. Picker spinner while provisioning
        api.listChannelsViaRuntime.mockResolvedValueOnce([{ ...feishuChannel, state: 'unconfigured' }, { ...weixinChannel, state: 'unconfigured' }]);
        let resolvePick!: (value: unknown) => void;
        api.provisionChannelViaRuntime.mockReturnValueOnce(new Promise((resolve) => { resolvePick = resolve; }));

        const pickerRender = render(
            <LanguageProvider>
                <ChannelsSettings />
            </LanguageProvider>,
        );
        fireEvent.click(await screen.findByRole('button', { name: pickWeixinButton }));
        expect(screen.getAllByRole('status').some((node) => node.textContent === pickWeixinLoading)).toBe(true);
        assertNoCjk(pickerRender.container);

        await act(async () => {
            resolvePick([{ ...feishuChannel, state: 'unconfigured' }, { ...weixinChannel, state: 'connected', settings: on }]);
        });
    });

    it('renders English copy with en-US date formatting and no CJK characters when language is en', async () => {
        localStorage.setItem('app_language', 'en');
        const fixedAt = Date.UTC(2026, 2, 15, 14, 30);
        const expectedEnDate = new Intl.DateTimeFormat('en-US', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        }).format(fixedAt);
        const enFeishu = { id: 'feishu', label: 'Feishu', provisionable: true };
        const carol = { channel: 'feishu', tenant: 't1', externalUserId: 'ou_ca23d94d08c1f8dd0cd860ecb98e1747' };

        api.listChannelsViaRuntime.mockResolvedValueOnce([{ ...enFeishu, state: 'connected', settings: on }]);
        api.listChannelAccessViaRuntime.mockResolvedValueOnce({
            members: [{ actor: { channel: 'feishu', tenant: 't1', externalUserId: 'ou_admin' }, role: 'account', since: fixedAt }],
            requests: [{ id: 'req-en-1', requester: carol, audience: 'group', text: 'Last month sales', at: fixedAt }],
        });

        const { container } = render(
            <LanguageProvider>
                <ChannelsSettings />
            </LanguageProvider>,
        );

        expect(await screen.findByText('"Last month sales"')).toBeInTheDocument();
        expect(screen.getByRole('navigation', { name: 'Bot list' })).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: 'Reply detail' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Get bind code' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
        expect(screen.getByText('/new')).toBeInTheDocument();
        expect(screen.getByText('/status')).toBeInTheDocument();
        expect(screen.getByText(/\/detail/)).toBeInTheDocument();
        expect(screen.getByText('/help')).toBeInTheDocument();
        expect(container.textContent).toContain(expectedEnDate);
        expect(container.textContent ?? '').not.toMatch(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/);
    });
});
