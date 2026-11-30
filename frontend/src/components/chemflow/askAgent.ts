/**
 * askAgent.ts —— 「让网站 Agent 解读结果」的共享辅助。
 *
 * 用途：在分子轨迹页（VQE / 真机运行）里一键把**当前结果的关键数值**整理成
 * 一段中文提示词，交给平台对话 Agent（orchestrator，可调用 chemflow 工具）解读，
 * 然后自动回到对话页看流式回答。
 *
 * 契约：
 *  - 新建一条独立会话（标题=``解读 <subject>``），不污染用户正在进行的对话；
 *  - 发送后关闭轨迹页 → 回到 ChatPanel，Agent 的回答以 SSE 流式上屏；
 *  - 任何失败都抛出，由调用方决定是否提示（不吞异常）。
 */
import { useAppStore } from '../../store/appStore';
import { useUiStore } from '../../store/uiStore';

/** 把多行上下文拼成一段结构化提示词。 */
export function buildInterpretPrompt(subject: string, lines: string[]): string {
  const body = lines.filter((l) => l && l.trim().length > 0).join('\n');
  return (
    `请作为量子化学助手，解读下面这条分子计算/真机结果，说明每个数值的含义、` +
    `可靠性与误差来源，并给出结论（是否需要更多 shots、活性空间是否够、` +
    `真机噪声影响、下一步建议）。\n\n` +
    `【对象】${subject}\n` +
    `【结果】\n${body}`
  );
}

/**
 * 新建会话 → 发送解读提示词 → 关闭轨迹页回到对话。返回新建会话 id。
 * 失败时抛出（例如发送被拒、无模型渠道）——调用方负责展示错误。
 */
export async function interpretViaAgent(
  subject: string,
  lines: string[],
): Promise<void> {
  const prompt = buildInterpretPrompt(subject, lines);
  const app = useAppStore.getState();
  await app.createConversation(`解读 ${subject}`);
  await app.sendMessage(prompt);
  useUiStore.getState().closeTrajectories();
}
