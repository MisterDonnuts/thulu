package stage

var TaskTypeIcons = []string{
	"bug",
	"feature",
	"chore",
	"spike",
	"rocket",
	"shield",
	"book",
	"bolt",
	"refresh",
	"question",
	"alert",
	"palette",
	"plug",
	"database",
	"checklist",
	"clock",
	"star",
	"users",
}

var taskTypeIconSet = func() map[string]bool {
	m := make(map[string]bool, len(TaskTypeIcons))
	for _, i := range TaskTypeIcons {
		m[i] = true
	}
	return m
}()

func ValidTaskTypeIcon(icon string) bool { return taskTypeIconSet[icon] }
