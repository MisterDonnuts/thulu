package learning

func WeighMarks(f *Facts, marks []Signal) []Signal {
	out := make([]Signal, len(marks))
	copy(out, marks)
	for i := range out {
		m := &out[i]
		m.Weight = Weights[SignalMark]
		for j := range f.Kickbacks {
			if k := &f.Kickbacks[j]; k.From == m.Stage && k.At.After(m.At) {
				m.Weight = weakMarkWeight
				break
			}
		}
	}
	return out
}

func Score(signals []Signal) int {
	n := 0
	for i := range signals {
		n += signals[i].Weight
	}
	return n
}

func ShouldReview(signals []Signal, threshold int) bool {
	for i := range signals {
		if signals[i].Type == SignalMark {
			return true
		}
	}
	return len(signals) > 0 && Score(signals) >= threshold
}
