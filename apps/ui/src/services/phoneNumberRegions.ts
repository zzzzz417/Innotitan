export interface PhoneCallingCodeOption {
  callingCode: `+${number}`;
  labelZh: string;
  labelEn: string;
}

export const DEFAULT_PHONE_CALLING_CODE = '+86' as const;

export const PHONE_CALLING_CODE_OPTIONS: readonly PhoneCallingCodeOption[] = [
  { callingCode: '+86', labelZh: '中国大陆', labelEn: 'China mainland' },
  { callingCode: '+852', labelZh: '中国香港', labelEn: 'Hong Kong SAR' },
  { callingCode: '+853', labelZh: '中国澳门', labelEn: 'Macao SAR' },
  { callingCode: '+886', labelZh: '中国台湾', labelEn: 'Taiwan' },
  { callingCode: '+1', labelZh: '美国 / 加拿大', labelEn: 'United States / Canada' },
  { callingCode: '+81', labelZh: '日本', labelEn: 'Japan' },
  { callingCode: '+82', labelZh: '韩国', labelEn: 'South Korea' },
  { callingCode: '+65', labelZh: '新加坡', labelEn: 'Singapore' },
  { callingCode: '+60', labelZh: '马来西亚', labelEn: 'Malaysia' },
  { callingCode: '+66', labelZh: '泰国', labelEn: 'Thailand' },
  { callingCode: '+84', labelZh: '越南', labelEn: 'Vietnam' },
  { callingCode: '+63', labelZh: '菲律宾', labelEn: 'Philippines' },
  { callingCode: '+62', labelZh: '印度尼西亚', labelEn: 'Indonesia' },
  { callingCode: '+91', labelZh: '印度', labelEn: 'India' },
  { callingCode: '+61', labelZh: '澳大利亚', labelEn: 'Australia' },
  { callingCode: '+64', labelZh: '新西兰', labelEn: 'New Zealand' },
  { callingCode: '+44', labelZh: '英国', labelEn: 'United Kingdom' },
  { callingCode: '+33', labelZh: '法国', labelEn: 'France' },
  { callingCode: '+49', labelZh: '德国', labelEn: 'Germany' },
  { callingCode: '+39', labelZh: '意大利', labelEn: 'Italy' },
  { callingCode: '+34', labelZh: '西班牙', labelEn: 'Spain' },
  { callingCode: '+31', labelZh: '荷兰', labelEn: 'Netherlands' },
  { callingCode: '+32', labelZh: '比利时', labelEn: 'Belgium' },
  { callingCode: '+41', labelZh: '瑞士', labelEn: 'Switzerland' },
  { callingCode: '+43', labelZh: '奥地利', labelEn: 'Austria' },
  { callingCode: '+46', labelZh: '瑞典', labelEn: 'Sweden' },
  { callingCode: '+47', labelZh: '挪威', labelEn: 'Norway' },
  { callingCode: '+45', labelZh: '丹麦', labelEn: 'Denmark' },
  { callingCode: '+358', labelZh: '芬兰', labelEn: 'Finland' },
  { callingCode: '+48', labelZh: '波兰', labelEn: 'Poland' },
  { callingCode: '+351', labelZh: '葡萄牙', labelEn: 'Portugal' },
  { callingCode: '+353', labelZh: '爱尔兰', labelEn: 'Ireland' },
  { callingCode: '+30', labelZh: '希腊', labelEn: 'Greece' },
  { callingCode: '+420', labelZh: '捷克', labelEn: 'Czechia' },
  { callingCode: '+36', labelZh: '匈牙利', labelEn: 'Hungary' },
  { callingCode: '+40', labelZh: '罗马尼亚', labelEn: 'Romania' },
  { callingCode: '+7', labelZh: '俄罗斯 / 哈萨克斯坦', labelEn: 'Russia / Kazakhstan' },
  { callingCode: '+380', labelZh: '乌克兰', labelEn: 'Ukraine' },
  { callingCode: '+90', labelZh: '土耳其', labelEn: 'Türkiye' },
  { callingCode: '+972', labelZh: '以色列', labelEn: 'Israel' },
  { callingCode: '+971', labelZh: '阿联酋', labelEn: 'United Arab Emirates' },
  { callingCode: '+966', labelZh: '沙特阿拉伯', labelEn: 'Saudi Arabia' },
  { callingCode: '+55', labelZh: '巴西', labelEn: 'Brazil' },
  { callingCode: '+52', labelZh: '墨西哥', labelEn: 'Mexico' },
  { callingCode: '+54', labelZh: '阿根廷', labelEn: 'Argentina' },
  { callingCode: '+56', labelZh: '智利', labelEn: 'Chile' },
  { callingCode: '+57', labelZh: '哥伦比亚', labelEn: 'Colombia' },
  { callingCode: '+51', labelZh: '秘鲁', labelEn: 'Peru' },
  { callingCode: '+27', labelZh: '南非', labelEn: 'South Africa' },
  { callingCode: '+20', labelZh: '埃及', labelEn: 'Egypt' },
  { callingCode: '+234', labelZh: '尼日利亚', labelEn: 'Nigeria' },
  { callingCode: '+254', labelZh: '肯尼亚', labelEn: 'Kenya' },
];

export function phoneCallingCodeLabel(option: PhoneCallingCodeOption, locale: string): string {
  return `${locale.startsWith('zh') ? option.labelZh : option.labelEn} ${option.callingCode}`;
}

export function normalizeNationalPhoneNumber(value: string): string {
  return value.trim().replace(/[\s().-]+/gu, '');
}

export function composeE164Phone(callingCode: string, nationalNumber: string): string {
  return `${callingCode}${normalizeNationalPhoneNumber(nationalNumber)}`;
}

export function splitE164PhoneForEditor(value: string): {
  callingCode: string;
  nationalNumber: string;
} {
  const compact = value.trim().replace(/[\s().-]+/gu, '');
  if (!/^\+[1-9]\d*$/u.test(compact)) {
    return {
      callingCode: DEFAULT_PHONE_CALLING_CODE,
      nationalNumber: normalizeNationalPhoneNumber(value).replace(/^\+/u, ''),
    };
  }

  const option = [...PHONE_CALLING_CODE_OPTIONS]
    .sort((left, right) => right.callingCode.length - left.callingCode.length)
    .find(({ callingCode }) => compact.startsWith(callingCode));
  const callingCode = option?.callingCode ?? compact.slice(0, Math.min(4, compact.length - 1));
  return {
    callingCode,
    nationalNumber: compact.slice(callingCode.length),
  };
}
