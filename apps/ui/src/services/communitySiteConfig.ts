import { z } from 'zod';

export const communitySiteConfigSchema = z.object({
  hero: z.object({
    enabled: z.boolean(),
    title: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(500),
    actionLabel: z.string().trim().min(1).max(24),
    modelKeys: z
      .array(z.enum(['vase', 'lamp', 'powerbank', 'clamp', 'robot', 'drone']))
      .min(1)
      .max(6)
      .refine((v) => new Set(v).size === v.length, '模型不能重复'),
    intervalMs: z.number().int().min(1000).max(15000),
  }),
  footer: z.object({
    enabled: z.boolean(),
    labels: z.array(z.string().trim().min(1).max(24)).min(1).max(4),
    intervalMs: z.number().int().min(1000).max(15000),
  }),
  announcement: z
    .object({
      enabled: z.boolean(),
      level: z.enum(['info', 'warning', 'maintenance']),
      title: z.string().trim().max(80),
      message: z.string().trim().max(2000),
      imageUrl: z
        .string()
        .url()
        .refine((v) => /^https?:\/\//.test(v))
        .nullable()
        .optional(),
      actionLabel: z.string().trim().max(40),
      actionUrl: z.union([
        z.literal(''),
        z
          .string()
          .trim()
          .url()
          .max(2048)
          .refine((v) => /^https?:\/\//.test(v), '链接仅支持 HTTP 或 HTTPS'),
      ]),
    })
    .superRefine((v, c) => {
      if (Boolean(v.actionLabel) !== Boolean(v.actionUrl))
        c.addIssue({
          code: z.ZodIssueCode.custom,
          message: '操作文字和链接必须同时填写',
          path: ['actionUrl'],
        });
      if (v.enabled && !v.message && !v.title && !v.imageUrl)
        c.addIssue({ code: z.ZodIssueCode.custom, message: '请填写公告内容', path: ['message'] });
    }),
});
export type CommunitySiteConfig = z.infer<typeof communitySiteConfigSchema>;
export const DEFAULT_COMMUNITY_SITE_CONFIG: CommunitySiteConfig = {
  hero: {
    enabled: true,
    title: '造出真模型。',
    description:
      'InnoStudio 是一款 AI 三维建模平台。用文字或图片描述你的想法，它会一步步搭建出你想要的三维模型。全部参数化，可继续编辑，归你所有。',
    actionLabel: '开始创作',
    modelKeys: ['vase', 'lamp', 'powerbank', 'clamp', 'robot', 'drone'],
    intervalMs: 3000,
  },
  footer: { enabled: true, labels: ['INNO STUDIO', 'INNO TITAN'], intervalMs: 5000 },
  announcement: {
    enabled: false,
    level: 'info',
    title: '',
    message: '',
    imageUrl: null,
    actionLabel: '',
    actionUrl: '',
  },
};

export async function getCommunitySiteConfig(): Promise<CommunitySiteConfig> {
  const { apiRequest } = await import('./apiClient');
  const response = await apiRequest<{ config: unknown }>('/api/community/site-config', {
    method: 'GET',
    anonymous: true,
  });
  return communitySiteConfigSchema.parse(response.config);
}
