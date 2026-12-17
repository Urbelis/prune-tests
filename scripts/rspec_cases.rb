# frozen_string_literal: true

# Reads NUL-separated repository-relative paths on stdin and prints the RSpec
# declarations of each file as JSON. Sources are parsed, never loaded.
abort "Found Ruby #{RUBY_VERSION}." if RUBY_VERSION.to_i < 4

require 'json'
require 'digest'
require 'prism'

module RspecCases
  SUITES = %i[describe context feature example_group shared_examples shared_examples_for shared_context
              xdescribe xcontext xfeature fdescribe fcontext ffeature].freeze
  TESTS = %i[it specify example scenario its xit xspecify xexample xscenario fit fspecify fexample fscenario
             skip pending].freeze
  INCLUSIONS = %i[it_behaves_like it_should_behave_like include_examples].freeze
  DISABLED = %i[xdescribe xcontext xfeature xit xspecify xexample xscenario skip pending].freeze
  LOOPS = %i[each each_with_index each_with_object each_pair each_key each_value each_slice map flat_map
             times].freeze
  LAZY = [Prism::IfNode, Prism::UnlessNode, Prism::CaseNode, Prism::CaseMatchNode, Prism::WhileNode,
          Prism::UntilNode, Prism::DefNode, Prism::LambdaNode, Prism::AndNode, Prism::OrNode,
          Prism::RescueNode].freeze
  EXPECTATIONS = %i[expect is_expected are_expected expect_any_instance_of].freeze
  LITERALS = [Prism::StringNode, Prism::SymbolNode, Prism::IntegerNode, Prism::FloatNode, Prism::TrueNode,
              Prism::FalseNode, Prism::NilNode].freeze
  # Every node carries these two flags; they record layout, not meaning.
  LAYOUT_FLAGS = 0b11

  State = Struct.new(:scope, :contexts, :eager, :parameterized, :inactive) do
    def enter(offset, **changes) = self.class.new(**to_h, contexts: contexts + [offset], **changes)
  end

  # Collects the declarations of one parsed file.
  class File
    attr_reader :cases

    def initialize(root)
      @cases = []
      @digests = {}.compare_by_identity
      visit(root, State.new([], [], true, false, false))
    end

    private

    def visit(node, state)
      if node.is_a?(Prism::CallNode)
        if test?(node) || inclusion?(node)
          record(node, state)
          # A block given to an inclusion holds examples of its own, which are inventoried but not paired.
          return visit_block(node, state) if inclusion?(node) && node.block.is_a?(Prism::BlockNode)
          return
        end
        return visit_block(node, state) if node.block.is_a?(Prism::BlockNode)
      elsif node.is_a?(Prism::ForNode)
        state = state.enter(node.location.start_offset, parameterized: true)
      elsif LAZY.any? { |type| node.is_a?(type) }
        state = state.enter(node.location.start_offset, eager: false)
      end
      node.compact_child_nodes.each { |child| visit(child, state) }
    end

    def visit_block(node, state)
      offset = node.block.location.start_offset
      inner =
        if suite?(node)
          state.enter(offset, scope: state.scope + [text(title(node))],
                              inactive: state.inactive || DISABLED.include?(node.name) || skipped?(node))
        elsif LOOPS.include?(node.name)
          state.enter(offset, parameterized: true)
        else
          state.enter(offset, eager: false)
        end
      visit(node.block.body, inner) if node.block.body
    end

    def suite?(node)
      SUITES.include?(node.name) && (node.receiver.nil? || node.receiver.slice == 'RSpec')
    end

    def test?(node)
      return false unless node.receiver.nil? && TESTS.include?(node.name)

      block = node.block.is_a?(Prism::BlockNode)
      %i[skip pending].include?(node.name) ? block : block || !arguments(node).empty?
    end

    def inclusion?(node) = node.receiver.nil? && INCLUSIONS.include?(node.name) && !arguments(node).empty?

    def arguments(node) = node.arguments&.arguments || []

    def record(node, state)
      block = node.block if node.block.is_a?(Prism::BlockNode)
      inclusion = INCLUSIONS.include?(node.name)
      body = inclusion ? [node] : statements(block)
      assertions = []
      calls = Hash.new { |hash, key| hash[key] = [] }
      body.each { |statement| inspect(statement, assertions, calls) } unless inclusion
      @cases << {
        title: text(inclusion ? node.slice.lines.first.strip : title(node)),
        line: node.location.start_line, end: node.location.end_line, scope: state.scope,
        parameterized: state.parameterized,
        inactive: state.inactive || DISABLED.include?(node.name) || skipped?(node) || skips_first?(body),
        eager: state.eager, resolved: inclusion || !block.nil?,
        context: JSON.generate([state.contexts, *(inclusion ? [nested?(node)] : registration(node, block))]),
        statements: inclusion ? [included(node)] : body.map { |statement| digest(statement) },
        assertions: assertions,
        variedCalls: varied(calls)
      }
    end

    # Inputs other than the title that select how a declaration runs. The aliases of `it` register the
    # same example, while the first argument of `its` names what the example reads.
    def registration(node, block)
      attribute = node.name == :its
      selecting = arguments(node).drop(attribute ? 0 : 1)
      [attribute, selecting.map { |argument| digest(argument) }, digest(block&.parameters)]
    end

    # `include_examples` adds the shared examples to the current group, the other inclusions to a group
    # of their own, so the two are different registrations.
    def nested?(node) = node.name != :include_examples

    # The block customizes the included examples, so it is part of what the inclusion runs.
    def included(node) = JSON.generate(digest([arguments(node), node.block]))

    def statements(block)
      case block&.body
      when nil then []
      when Prism::StatementsNode then block.body.body
      else [block.body]
      end
    end

    def title(node)
      first = arguments(node).first
      case first
      when Prism::StringNode then first.unescaped
      when Prism::SymbolNode then first.unescaped
      when nil then node.block.is_a?(Prism::BlockNode) ? node.block.body&.slice.to_s.split.join(' ') : ''
      else first.slice
      end
    end

    # Source bytes need not be valid in the encoding the output uses.
    def text(string) = string.encode('UTF-8', invalid: :replace, undef: :replace).scrub

    def skipped?(node)
      arguments(node).drop(1).any? do |argument|
        case argument
        when Prism::SymbolNode then %w[skip pending].include?(argument.unescaped)
        when Prism::KeywordHashNode
          argument.elements.any? do |pair|
            pair.is_a?(Prism::AssocNode) && pair.key.is_a?(Prism::SymbolNode) &&
              %w[skip pending].include?(pair.key.unescaped) &&
              !pair.value.is_a?(Prism::FalseNode) && !pair.value.is_a?(Prism::NilNode)
          end
        end
      end
    end

    def skips_first?(body)
      first = body.first
      first.is_a?(Prism::CallNode) && first.receiver.nil? && %i[skip pending].include?(first.name)
    end

    def inspect(node, assertions, calls)
      if node.is_a?(Prism::CallNode)
        return assertions << digest(node) if assertion?(node)

        if arguments(node).any? { |argument| LITERALS.any? { |type| argument.is_a?(type) } }
          calls[call_name(node)] << arguments(node).map { |argument| digest(argument) }
        end
      end
      node.compact_child_nodes.each { |child| inspect(child, assertions, calls) }
    end

    def assertion?(node)
      case node.name
      when :to, :not_to, :to_not
        root = node.receiver
        root.is_a?(Prism::CallNode) && root.receiver.nil? && EXPECTATIONS.include?(root.name)
      when :should, :should_not then true
      else node.receiver.nil? && node.name.match?(/\A(?:assert|refute)(?:_|\z)/)
      end
    end

    def call_name(node)
      case node.receiver
      when nil then node.name.to_s
      when Prism::ConstantReadNode, Prism::ConstantPathNode then text("#{node.receiver.slice}.#{node.name}")
      else ".#{node.name}"
      end
    end

    def varied(calls)
      calls.filter_map { |call, values| { call: call, variants: values.uniq.size } if values.uniq.size > 1 }
           .sort_by { |row| [-row[:variants], row[:call]] }
    end

    # Hash syntax and literal values. Layout, comments, quote style, optional
    # parentheses and the block delimiter style have no effect.
    def digest(value)
      case value
      when Prism::Node
        @digests[value] ||= begin
          fields = value.deconstruct_keys(nil).filter_map do |key, field|
            [key, digest(field)] unless %i[node_id location].include?(key) || key.end_with?('_loc')
          end
          Digest::SHA256.hexdigest(JSON.generate([value.type, flags(value), fields]))
        end
      when Array then value.map { |item| digest(item) }
      else value.inspect
      end
    end

    def flags(node)
      flags = node.send(:flags) & ~LAYOUT_FLAGS
      node.is_a?(Prism::CallNode) ? flags & ~Prism::CallNodeFlags::VARIABLE_CALL : flags
    end
  end

  def self.run(root, paths)
    paths.map do |path|
      result = Prism.parse_file(::File.join(root, path))
      next { path: path, errors: result.errors.map { |error| { line: error.location.start_line } } } if result.failure?

      { path: path, cases: File.new(result.value).cases }
    rescue StandardError => e
      # One unreadable file must not cost the others their results.
      { path: path, errors: [{ line: 0, message: e.class.name }] }
    end
  end
end

if $PROGRAM_NAME == __FILE__
  paths = $stdin.binmode.read.force_encoding('UTF-8').split("\0")
  puts JSON.generate(RspecCases.run(ARGV.fetch(0), paths))
end
