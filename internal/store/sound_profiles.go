package store

import "math/bits"

// ClickSoundProfiles records the distinct profiles used on saved clicks.
type ClickSoundProfiles uint8

var soundProfileSchemaTable = schemaTable{"click_sound_profiles", []string{"user_id", "profiles"}}

func ParseClickSoundProfile(name string) (ClickSoundProfiles, bool) {
	// These positions are persisted. Append new names without reordering them.
	for i, profile := range [...]string{"classic", "blip", "clack", "clunk", "low-beep", "soft-chime"} {
		if name == profile {
			return 1 << i, true
		}
	}
	return 0, false
}

func (p ClickSoundProfiles) count() int { return bits.OnesCount8(uint8(p)) }
