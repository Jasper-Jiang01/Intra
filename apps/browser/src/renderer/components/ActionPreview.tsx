import { useState } from 'react';
import { useI18n } from '@/i18n/index.tsx';
import type { CollaborationTask } from '@/lib/collaboration-tasks';
import { TaskBoard } from './ui/agent-task-card';
import { ActionIcon } from './ui/action-icon';
import './action-preview.css';

// Standalone interaction sample. No IPC, client credentials, or live session writes.
function sampleTasks(done: boolean, en: boolean): CollaborationTask[] {
  const claude = { id: 'claude', name: 'Claude Code' };
  const codex = { id: 'codex', name: 'Codex' };
  const cursor = { id: 'cursor', name: 'Cursor' };
  const rows = (labels: string[], owners: string[], completed: number, running: number) =>
    labels.map((label, i) => ({ id: String(i), label, agent: owners[i], done: i < completed,
      working: i >= completed && i < completed + running }));
  return [
    {
      id: 'preview', title: en ? 'Investigate preview failure' : '排查预览加载失败', local: false,
      actors: [claude, codex, cursor], status: done ? 'done' : 'running', priority: 'High',
      elapsed: 138, illustration: done ? 'Complete' : 'Fork',
      steps: rows(en ? ['Locate stack trace', 'Check API response', 'Inspect preview component',
        'Verify empty data handling', 'Reproduce an empty list', 'Summarize findings', 'Generate regression tests'] :
        ['定位异常堆栈', '核对接口响应', '检查预览组件', (done ? '' : '正在') + '验证空数据处理逻辑',
          (done ? '' : '正在') + '复现列表为空的场景', '汇总根因与修复建议', '生成回归测试'],
        ['claude', 'codex', 'cursor', 'codex', 'cursor', 'claude', 'codex'], done ? 7 : 3, done ? 0 : 2),
      retries: [
        { stepId: '2', actor: 'cursor', time: '01:12', label: en ? 'Empty preview response' : '预览窗口未返回内容' },
        { stepId: '2', actor: 'cursor', time: '01:26', label: en ? 'List loading timed out' : '等待列表加载超时' },
      ],
      recovery: en ? 'Resumed with a local example' : '已切换到本地示例，继续验证',
    },
    {
      id: 'compare', title: en ? 'Compare API docs' : '比对接口文档', local: false,
      actors: [claude, codex], status: 'running', priority: 'Medium', elapsed: 48, illustration: 'Sequential',
      steps: rows(en ? ['Read current docs', 'Extract previous parameters', 'Compare response fields',
        'Identify breaking changes', 'List changes'] : ['读取当前版本文档', '提取上个版本的参数',
        '正在比对返回字段', '标出不兼容的改动', '整理变更清单'],
        ['claude', 'codex', 'claude', 'codex', 'claude'], 2, 1), retries: [],
    },
    {
      id: 'release', title: en ? 'Prepare release notes' : '整理发布说明', local: false,
      actors: [cursor, claude], status: 'waiting', priority: 'Low', illustration: 'Pending',
      steps: rows(en ? ['Collect merged changes', 'Identify user-facing updates', 'Write release notes'] :
        ['收集本次合并记录', '归纳用户可见的变化', '生成发布说明'], ['cursor', 'claude', 'claude'], 0, 0),
      retries: [],
    },
  ];
}

export function PreviewTasks({ done }: { done: boolean }) {
  const { locale } = useI18n();
  const en = locale === 'en';
  return <TaskBoard tasks={sampleTasks(done, en)} footer={<>
    <span><ActionIcon name="ShieldCheck" />{en ? 'Isolated' : '安全隔离中'}</span>
    <div>{en ? '3 agents connected' : '3 个 Agent 已连接'}</div>
  </>} />;
}

function Stack({ title, lines, error }: { title: string; lines: string[]; error?: number }) {
  const [expanded, setExpanded] = useState(true);
  return <div className="sample-stack">
    <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><ActionIcon name="Expand" />{title}</button>
    {expanded && <div>{lines.map((line, index) => <div key={line} data-error={index === error}>
      {index + 1}　{line}
    </div>)}</div>}
  </div>;
}

export function PreviewMonitor({ done, onToggle, onExit }: {
  done: boolean; onToggle: () => void; onExit: () => void;
}) {
  const en = useI18n().locale === 'en';
  return <main className="center-stage act-sample" aria-label={en ? 'Local demonstration' : '本地演示'}>
    <div className="sample-address"><ActionIcon name="Google" />monitor.example.com/issues/DEMO-001<kbd>⌘ L</kbd></div>
    <div className="sample-monitor">
      <header><strong>Example Monitor</strong><span>Issues (42)</span>Performance　 Releases　 Alerts &amp; Pager<ActionIcon name="Lock" /></header>
      <section>
        <div className="sample-issue">
          DEMO-001 <span>Unresolved</span><span>sandbox</span>
          <button disabled>Resolve Issue</button><button disabled>Delete &amp; Discard</button>
        </div>
        <div className="sample-title">
          <h2>DemoError: No item selected in the sample list<br />(preview unavailable)</h2>
          <div>Events<strong>240</strong></div><div>Users<strong>12</strong></div>
        </div>
        <p>First seen 2 hours ago　 ·　 Last seen 3 minutes ago　 ·　 Release sample-ui@1.0.0</p>
        <div className="sample-details">
          <h3>TAGS &amp; CONTEXT</h3>
          {[[['service','sample-ui'], ['environment','sandbox'], ['release','sample-ui@1.0.0']],
            [['runtime','demo'], ['region','local'], ['http.method','GET'], ['http.status_code','404']],
            [['endpoint','GET /example/items']]].map(tags => <div key={tags[0]?.[0]} className="sample-tags">
              {tags.map(([key,value]) => <span key={key}>{key}<b>{value}</b></span>)}</div>)}
          <h3>STACK TRACE　 (MOST RECENT CALL FIRST)</h3>
          <Stack title="Sample list　 /　 Preview　 ·　 Line 4" error={3}
            lines={['Open the sample page', 'Load the example list', 'Check for a selected item',
              'No item selected', 'Skip preview', 'Return to the list']} />
          <Stack title="Sample window　 /　 Details　 ·　 Line 2"
            lines={['Open the detail panel', 'Preview unavailable', 'Display a sample message']} />
        </div>
      </section>
    </div>
    <footer><ActionIcon name="LiveShield" /><b>{en ? '3 agents collaborating' : '3 个 Agent 协作中'}</b>
      <span>{done ? (en ? 'Investigation complete' : '已完成预览故障排查')
        : en ? 'Investigating preview failure' : '正在排查预览加载失败'}</span>
      <button onClick={onToggle}>{done ? en ? 'Replay' : '重新演示' : en ? 'Show completion' : '查看完成态'}</button>
      <button onClick={onExit}>{en ? 'Exit demo' : '退出演示'}</button>
    </footer>
  </main>;
}
