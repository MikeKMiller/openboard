using System.Globalization;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using OpenBoard.Core;

namespace OpenBoard.App;

/// <summary>Next Up: the next work items of every chosen project, from the lanes chosen for it, on one
/// page. The server works it out from settings it keeps for every device; Customize changes them.</summary>
public sealed class NextUpView
{
    private readonly MainWindow shell;
    private readonly ScrollViewer scroll = new() { HorizontalScrollMode = ScrollMode.Disabled };
    private readonly ContentControl host = new() { HorizontalContentAlignment = HorizontalAlignment.Stretch, VerticalContentAlignment = VerticalAlignment.Stretch };

    public FrameworkElement Element => host;
    private AppModel Model => shell.Model;

    public NextUpView(MainWindow shell)
    {
        this.shell = shell;
        host.Id("next-up");
    }

    public void Render()
    {
        var lanes = Model.NextUpLanes().ToList();
        var header = Ui.Columns("*,auto",
            Ui.Column(4, Ui.Title("Next Up").Id("next-up-title"), Ui.Text(Summary(), 14, null, Ui.TextSecondary, wrap: true)),
            Ui.Button("Customize…", () => _ = Customize(), glyph: "").Id("next-up-customize").Margin(12, 0, 0, 0));
        var column = Ui.Column(20, header);
        if (lanes.Count == 0)
        {
            column.Children.Add(Ui.Unavailable("", "Nothing Up Next",
                "No work items in the chosen lanes. Customize picks the projects, lanes, and people shown."));
        }
        else
        {
            var tiles = new VariableSizedWrapGrid { Orientation = Orientation.Horizontal, ItemWidth = 480 };
            foreach (var group in lanes.GroupBy(lane => lane.Project.Id))
            {
                var card = ProjectCard(group.First().Project, group.ToList());
                card.Margin = new Thickness(0, 0, 16, 16);
                tiles.Children.Add(card);
            }
            column.Children.Add(tiles);
        }
        column.Padding = new Thickness(32, 28, 32, 32);
        column.MaxWidth = 1500;
        column.HorizontalAlignment = HorizontalAlignment.Left;
        var offset = scroll.VerticalOffset;
        scroll.Content = column;
        host.Content = scroll;
        if (offset > 0) scroll.ChangeView(null, offset, null, true);
    }

    private string Summary()
    {
        var settings = Model.NextUpSettings;
        var kinds = string.Join(" and ", settings.Statuses.Select(status => status.Title()));
        var chosen = settings.ProjectIds.Count(id => Model.ProjectWithId(id) is not null);
        var projects = settings.ProjectIds.Count == 0 ? "every project" : $"{chosen} chosen projects";
        var people = settings.AssigneeIds.Count == 0 ? "" : " · for " + string.Join(", ", settings.AssigneeIds
            .Select(id => id == "" ? "no one" : Model.AllAssignees.FirstOrDefault(person => person.Id == id)?.Name)
            .OfType<string>());
        return $"The first {settings.PerLane} in {kinds} lanes, from {projects}{people}.";
    }

    private FrameworkElement ProjectCard(Project project, List<(Project Project, Lane Lane, List<TaskItem> Tasks, uint Total)> lanes)
    {
        var title = new Button
        {
            Content = Ui.Columns("auto,*,auto",
                Parts.ProjectIcon(project, 18).Margin(0, 0, 8, 0),
                Ui.Text(project.Name, 16, FontWeights.SemiBold),
                Ui.Text(project.Key, 11, FontWeights.SemiBold, Ui.TextTertiary)),
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
            Background = Ui.Transparent,
            BorderThickness = new Thickness(0),
            Padding = new Thickness(4),
        }.Id($"next-up-project-{project.Key}", project.Name);
        title.Click += (_, _) => Model.Pager.Show(project.Id, Model);
        var column = Ui.Column(2, title);
        foreach (var (_, lane, tasks, total) in lanes)
        {
            var count = total > tasks.Count ? $"{tasks.Count} of {total}" : total.ToString(CultureInfo.InvariantCulture);
            column.Children.Add(Ui.Columns("auto,*,auto",
                Parts.StatusIcon(lane.Status, 12).Margin(0, 0, 6, 0),
                Ui.Text(lane.Name, 12, FontWeights.SemiBold, Ui.TextSecondary),
                Ui.Caption(count, Ui.TextTertiary)).Margin(8, 10, 8, 2));
            foreach (var task in tasks) column.Children.Add(Row(task));
        }
        return Ui.Card(column, 12);
    }

    private FrameworkElement Row(TaskItem task)
    {
        var assignee = Model.AssigneeOf(task);
        var grid = Ui.Columns("auto,auto,auto,*,auto,auto",
            Parts.PriorityIcon(task.Priority).Margin(0, 0, 8, 0),
            Ui.Text(Model.Identifier(task), 12, FontWeights.Medium, Ui.TextSecondary).Width(64),
            Parts.KindIcon(task.Kind, 14).Margin(0, 0, 8, 0),
            Ui.Text(task.Title, 14),
            task.DueDate is { } due ? Parts.DueChip(due, task.Status == TaskStatus.Done).Margin(8, 0, 0, 0) : null,
            assignee is not null ? Parts.Avatar(assignee, 20).Margin(8, 0, 0, 0) : null);
        var row = new Border { Child = grid, Padding = new Thickness(8, 6, 8, 6), CornerRadius = new CornerRadius(4), Background = Ui.Transparent }
            .Id($"next-up-task-{Model.Identifier(task)}", task.Title);
        SidebarView.Hover(row, false);
        row.Tapped += (_, _) => Model.Open(task);
        row.ContextFlyout = Parts.TaskMenu(shell, task);
        return row;
    }

    /// <summary>Projects, kinds of lane, lanes to leave out, items per lane, and whose work.</summary>
    private async Task Customize()
    {
        var saved = Model.NextUpSettings;
        // Choices naming what's gone are dropped. An empty project list means every project, so the
        // form keeps that apart (every) and won't save an explicit choice of none.
        var draft = new NextUpSettings
        {
            ProjectIds = saved.ProjectIds.Where(id => Model.ProjectWithId(id) is not null).ToList(),
            Statuses = saved.Statuses.ToList(),
            HiddenLaneIds = saved.HiddenLaneIds.ToList(),
            PerLane = saved.PerLane,
            AssigneeIds = saved.AssigneeIds.Where(id => id == "" || Model.AllAssignees.Any(person => person.Id == id)).ToList(),
        };
        var allProjects = draft.ProjectIds.Count == 0;
        ContentDialog? dialog = null;
        void Validate()
        {
            if (dialog is not null) dialog.IsPrimaryButtonEnabled = draft.Statuses.Count > 0 && (allProjects || draft.ProjectIds.Count > 0);
        }
        static void Toggle(List<string> list, string value, bool on)
        {
            list.Remove(value);
            if (on) list.Add(value);
        }

        var lanesPanel = Ui.Column(4);
        void DrawLanes()
        {
            lanesPanel.Children.Clear();
            var projects = draft.ProjectIds.Count == 0 ? Model.Projects : Model.Projects.Where(project => draft.ProjectIds.Contains(project.Id));
            foreach (var project in projects)
            {
                var lanes = Model.LanesOf(project.Id).Where(lane => draft.Statuses.Contains(lane.Status)).ToList();
                if (lanes.Count == 0) continue;
                var row = Ui.Row(12, Ui.Text(project.Name, 13, FontWeights.SemiBold).Width(140));
                foreach (var lane in lanes)
                {
                    var box = new CheckBox { Content = lane.Name, IsChecked = !draft.HiddenLaneIds.Contains(lane.Id), MinWidth = 0 };
                    box.Click += (_, _) => Toggle(draft.HiddenLaneIds, lane.Id, box.IsChecked != true);
                    row.Children.Add(box);
                }
                lanesPanel.Children.Add(row);
            }
        }

        var projectBoxes = new List<CheckBox>();
        var every = new CheckBox { Content = "Every project", IsChecked = draft.ProjectIds.Count == 0 }.Id("next-up-every-project");
        var projectsPanel = new VariableSizedWrapGrid { Orientation = Orientation.Horizontal, ItemWidth = 200 };
        projectsPanel.Children.Add(every);
        foreach (var project in Model.Projects)
        {
            var box = new CheckBox
            {
                Content = project.Name,
                IsChecked = draft.ProjectIds.Count == 0 || draft.ProjectIds.Contains(project.Id),
                IsEnabled = draft.ProjectIds.Count > 0,
            };
            box.Click += (_, _) => { Toggle(draft.ProjectIds, project.Id, box.IsChecked == true); DrawLanes(); Validate(); };
            projectBoxes.Add(box);
            projectsPanel.Children.Add(box);
        }
        every.Click += (_, _) =>
        {
            var all = every.IsChecked == true;
            allProjects = all;
            draft.ProjectIds = all ? new List<string>() : Model.Projects.Select(project => project.Id).ToList();
            foreach (var box in projectBoxes) { box.IsChecked = true; box.IsEnabled = !all; }
            DrawLanes();
            Validate();
        };

        var kindsPanel = Ui.Row(12);
        foreach (var status in new[] { TaskStatus.Doing, TaskStatus.Todo, TaskStatus.Backlog, TaskStatus.Done })
        {
            var box = new CheckBox { Content = status.Title(), IsChecked = draft.Statuses.Contains(status) }.Id($"next-up-kind-{status.ToString().ToLowerInvariant()}");
            box.Click += (_, _) =>
            {
                draft.Statuses.Remove(status);
                if (box.IsChecked == true) draft.Statuses.Add(status);
                DrawLanes();
                Validate();
            };
            kindsPanel.Children.Add(box);
        }

        var perLane = new NumberBox { Value = draft.PerLane, Minimum = 1, Maximum = 50, SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Inline, Width = 140 }
            .Id("next-up-per-lane");

        var peoplePanel = new VariableSizedWrapGrid { Orientation = Orientation.Horizontal, ItemWidth = 200 };
        var noOne = new CheckBox { Content = "No one", IsChecked = draft.AssigneeIds.Contains("") };
        noOne.Click += (_, _) => Toggle(draft.AssigneeIds, "", noOne.IsChecked == true);
        peoplePanel.Children.Add(noOne);
        // People who can take work, plus any archived one the filter still names, so it can be cleared.
        var choosable = Model.Assignees.Concat(Model.AllAssignees.Where(person => person.Archived && draft.AssigneeIds.Contains(person.Id)));
        foreach (var person in choosable)
        {
            var box = new CheckBox { Content = person.Archived ? $"{person.Name} (archived)" : person.Name, IsChecked = draft.AssigneeIds.Contains(person.Id) };
            box.Click += (_, _) => Toggle(draft.AssigneeIds, person.Id, box.IsChecked == true);
            peoplePanel.Children.Add(box);
        }

        DrawLanes();
        var content = Ui.Column(14,
            Ui.Text("Saved on the server, so every device shows the same Next Up.", 13, null, Ui.TextSecondary, wrap: true),
            Section("Projects (with Every project off, pick at least one)", projectsPanel),
            Section("Lanes", kindsPanel),
            Section("Leave out", lanesPanel),
            Section("Work items per lane", perLane),
            Section("Only for (none checked: everyone's)", peoplePanel));
        dialog = new ContentDialog
        {
            Title = "Customize Next Up",
            Content = new ScrollViewer { Content = content, MaxHeight = 520 },
            PrimaryButtonText = "Save",
            CloseButtonText = "Cancel",
            DefaultButton = ContentDialogButton.Primary,
        }.Id("next-up-dialog");
        dialog.Resources["ContentDialogMaxWidth"] = 720.0;
        Validate();
        if (await shell.ShowDialog(dialog) != ContentDialogResult.Primary) return;
        draft.PerLane = double.IsNaN(perLane.Value) ? 3 : (uint)Math.Clamp(perLane.Value, 1, 50);
        if (draft.Statuses.Count == 0 || (!allProjects && draft.ProjectIds.Count == 0)) return;
        Model.SaveNextUpSettings(draft);
        shell.Invalidate();
    }

    private static FrameworkElement Section(string title, UIElement content) =>
        Ui.Column(6, Ui.Text(title, 13, FontWeights.SemiBold), content);
}
