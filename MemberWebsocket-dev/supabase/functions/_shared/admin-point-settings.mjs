// Shared read projection for the ordinary admin and the scoped native root editor.
export function taipeiSettingsDate() {
  const parts = {};
  new Intl.DateTimeFormat("en-CA",{ timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit" })
    .formatToParts(new Date()).forEach((part) => { if (part.type !== "literal") parts[part.type] = part.value; });
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function isExpiredCard(row, today = taipeiSettingsDate()) {
  return row.expiry_mode === "date" && Boolean(row.expires_on) && String(row.expires_on) < today;
}

export function mapTicketTemplate(row) {
  return {
    ticketTemplateId: row.ticket_template_id,
    title: row.title,
    ticketType: row.ticket_type,
    description: row.description || "",
    usageMethod: row.usage_method || "",
    usageInstructions: row.usage_instructions || "",
    prizes: Array.isArray(row.prizes) ? row.prizes : [],
    status: row.status,
    requiresLocation: Boolean(row.requires_location),
    redemptionLocations: Array.isArray(row.redemption_locations) ? row.redemption_locations : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function adminPointSettingsClient({cardRows, rewardRows, templateRows}, today = taipeiSettingsDate()) {
  const templateById = new Map(templateRows.map((row) => [row.id,row]));
  const rewardsByCard = new Map();
  for (const reward of rewardRows) {
    const template = templateById.get(reward.ticket_template_id);
    if (!template) continue;
    const list = rewardsByCard.get(reward.point_card_id) || [];
    list.push({
      rewardId: reward.reward_id,
      rewardDbId: reward.id,
      thresholdStamps: Number(reward.threshold_stamps),
      ticketTemplateId: template.ticket_template_id,
      ticketTemplateDbId: template.id,
      rewardType: template.ticket_type,
      rewardTitle: template.title,
      rewardDescription: template.description || "",
      usageMethod: template.usage_method || "",
      usageInstructions: template.usage_instructions || "",
      prizes: Array.isArray(template.prizes) ? template.prizes : [],
      requiredServiceIds: Array.isArray(reward.required_service_ids) ? reward.required_service_ids : [],
      requiredServiceMatchMode: Array.isArray(reward.required_service_groups) && reward.required_service_groups.length ? "groups" : reward.required_service_match_mode === "all" ? "all" : "any",
      requiredServiceGroups: Array.isArray(reward.required_service_groups) ? reward.required_service_groups : [],
      requiredServiceTypes: [],
      updatedAt: reward.updated_at,
    });
    rewardsByCard.set(reward.point_card_id,list);
  }
  return {
    cards: cardRows.map((row) => ({
      cardId: row.card_id,
      title: row.title,
      description: row.description || "",
      status: row.status,
      accent: row.accent,
      styleKey: row.style_key,
      expiryMode: row.expiry_mode,
      expiresOn: row.expires_on || "",
      sortOrder: Number(row.sort_order || 0),
      usageMethod: row.usage_method || "",
      usageInstructions: row.usage_instructions || "",
      benefitDescription: row.benefit_description || "",
      expired: isExpiredCard(row, today),
      rewards: rewardsByCard.get(row.id) || [],
      rewardCount: (rewardsByCard.get(row.id) || []).length,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    tickets: templateRows.map(mapTicketTemplate),
  };
}
