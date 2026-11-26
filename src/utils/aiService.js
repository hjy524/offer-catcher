import { backendConfig, apiRequest } from '@/utils/backend'
import { useUserStore } from '@/stores/user'

function demoReply(text) {
  if (/面试|面经/.test(text)) {
    return '### 面试准备示例\n1. 选一个与目标岗位相关的项目。\n2. 用 STAR 说明背景、你的职责、实际行动和结果。\n3. 准备回答「为什么这么做」和「重做一次会改什么」。'
  }
  if (/简历|JD|投递/.test(text)) {
    return '### 简历检查示例\n先挑一个真实的目标岗位，把它的要求分为必需项和加分项。再给每个必需项对应一段已有经历。可以用本站的简历诊断找出关键词缺口。'
  }
  return '### 职业探索示例\n列出两个感兴趣的岗位，各找三条岗位描述。比较日常工作、入门要求和你已有的经历，选一个方向做一项一周内能完成的小练习。'
}

export const aiService = {
  get live() {
    return backendConfig.ai && (!backendConfig.cloud || useUserStore().isCloudUser)
  },

  async chat(messages) {
    if (!this.live) return demoReply(messages.at(-1)?.content || '')
    const { content } = await apiRequest('ai', { method: 'POST', data: { messages }, timeout: 95000 })
    return content
  },

  async chatStream(messages, onChunk) {
    if (!this.live) {
      const content = await this.chat(messages)
      onChunk(content)
      return content
    }
    const response = await fetch('/api/offer/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, stream: true }),
      signal: AbortSignal.timeout(95000)
    })
    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      throw new Error(body.message || 'AI 服务请求失败')
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let pending = ''
    let text = ''
    try {
      while (true) {
        const { value, done } = await reader.read()
        pending += value || ''
        const lines = pending.split('\n')
        pending = done ? '' : lines.pop()
        for (const line of lines) {
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (payload === '[DONE]') {
            if (!text.trim()) throw new Error('AI 服务未返回有效内容')
            return text
          }
          if (!payload) continue
          const chunk = JSON.parse(payload).choices?.[0]?.delta?.content
          if (chunk) {
            text += chunk
            onChunk(chunk)
          }
        }
        if (done) throw new Error('AI 回复中断，请重试')
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  },

  async analyzeResume(text) {
    const prompt = `分析以下简历提取结构化信息（JSON格式）：\n${text}\n\n输出JSON：{"name":"姓名","education":"学历","major":"专业","experience":["实习经历"],"projects":["项目"],"skills":["技能"],"intent":"求职意向","summary":"简介"}`
    return this.chat([{ role: 'user', content: prompt }])
  },

  async matchJobs(resumeData, jobs) {
    const prompt = `根据简历从岗位列表智能匹配（0-100分），输出JSON：\n简历：${JSON.stringify(resumeData)}\n岗位：${JSON.stringify(jobs)}\n\n输出格式：{"matches":[{"job_id":"ID","score":85,"highlights":["亮点"],"weaknesses":["短板"]}]}`
    return this.chat([{ role: 'user', content: prompt }])
  },

  async diagnoseResume(resumeText, jdText) {
    const prompt = `请对标JD对简历进行诊断分析：\n\nJD内容：\n${jdText}\n\n简历内容：\n${resumeText}\n\n请输出JSON格式：{"score":80,"meetItems":["达标项"],"missingItems":["缺失项"],"redundantItems":["冗余项"],"suggestions":["建议1","建议2"]}\n注意：score必须真实反映两者匹配度，乱码/不相关内容得分应<20`
    return this.chat([{ role: 'user', content: prompt }])
  },

  async optimizeResume(resumeText, jdText) {
    const prompt = `请根据JD优化简历内容，按STAR法则重写经历部分：\n\nJD：${jdText}\n\n原始简历：${resumeText}\n\n保留原文中能核实的事实，不得编造经历或数字。输出优化后的完整简历文本（Markdown格式）。`
    return this.chat([{ role: 'user', content: prompt }])
  },

  async careerConsultation(history, userInput) {
    const systemPrompt = {
      role: 'system',
      content: '你是专业的职业规划咨询师，擅长帮应届生梳理方向、解答求职疑惑。请用友好专业的语气回答，适当使用表情符号。'
    }
    const messages = [systemPrompt, ...history.map(h => ({ role: h.role === 'user' ? 'user' : 'assistant', content: h.content })), { role: 'user', content: userInput }]
    return this.chat(messages)
  }
}
