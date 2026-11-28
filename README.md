# likeprompt-skills

一套标准化的 AI Agent 技能库，将零散的提示词、执行流程、参考文档打包为可复用的独立 Skill，实现一次编写、多端复用。


## 目录结构

```
likeprompt-skills/
├── README.md                  # 项目说明
├── skills/                    # 所有技能包
│   ├── .system/               # 系统技能（核心内置，自动安装）
│   ├── .curated/              # 精选技能（生产可用，社区审核）
│   │   └── amazon-visual-designer/
│   └── .experimental/         # 实验技能（早期探索，仍在迭代）
```

### 三层分级

| 目录 | 说明 | 安装方式 | 适用场景 |
|------|------|----------|----------|
| `.system` | 核心系统技能，稳定性最高 | 自动安装 | 代码编辑、测试等核心通用能力 |
| `.curated` | 精选技能，经过审核，生产可用 | 按名称安装 | 项目管理、视觉设计等通用进阶能力 |
| `.experimental` | 实验性技能，仍在迭代 | 按路径/URL手动安装 | 新功能测试、定制化探索 |

## 可用技能

### .curated

| 技能 | 说明 |
|------|------|
| [amazon-visual-designer](skills/.curated/amazon-visual-designer/SKILL.md) | Amazon US 产品视觉设计助手，支持产品底图提取特征、合规图片生成与质检 |

### .experimental

| 技能 | 说明 |
|------|------|
| [windows-desktop-rpa](skills/.experimental/windows-desktop-rpa/SKILL.md) | Windows 桌面自动化原型，支持定位控件、读写文本、点击并回读结果 |
| [zhihu-auto-publish](skills/.experimental/zhihu-auto-publish/SKILL.md) | 知乎文章自动发布：主题写作、AI 插画封面、浏览器自动化填写与发布，支持登录态检测与扫码等待 |

## 单个 Skill 标准结构

每个 Skill 是一个独立文件夹，`SKILL.md` 为唯一必需文件：

```
my-skill/
├── SKILL.md           # 必填：技能定义、规则、工作流、触发条件
├── references/        # 可选：参考文档
├── scripts/           # 可选：辅助脚本
└── assets/            # 可选：图片、模板等资源
```

### SKILL.md 格式

```markdown
---
name: "my-skill"
description: "一句话描述技能的用途。"
---

# My Skill

## Description
技能的详细描述。

## When to Use
触发条件说明。

## Workflow
1. 步骤一
2. 步骤二
```

## 使用方式

1. 将技能目录放入对应的层级目录（`.system` / `.curated` / `.experimental`）
2. 确保技能目录根下包含 `SKILL.md` 文件
3. AI Agent 加载技能后，按照 `SKILL.md` 中定义的规则和流程执行任务
