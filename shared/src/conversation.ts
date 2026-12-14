// ADR-094 (Proposto) dec. 7: a group conversation holds at most 9 participants — whoever opens it and up to
// 8 others (people or the opener's own agents). Domain constant, shared by the ACL's refusal and the UI's offer.
export const GROUP_MAX_OTHERS = 8

// PLANO-CAPACIDADE §8.5 (BG2): the most people a channel is created with (its creator not counted). The server
// counts the creation's invites against a per-room burst of 100 (BG1), and the custody's invite, which comes after
// them, counts against the same burst. More people are added afterwards, from the channel's panel.
export const CHANNEL_CREATE_MAX_MEMBERS = 99
